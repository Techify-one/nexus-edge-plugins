import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index.js";
import type { AsaasBindings } from "../src/env.js";

const payload =
  "00020126710014br.gov.bcb.pix01362ae3db4c-9f04-44de-9a39-adcc98a334c20209Churrasco520400005303986540550.005802BR5913John Doe6009Joinville62290525JHOND00000000465493ASA6304DB5E";
const transactionId = "aa10c444-3f02-40e7-a248-2d00cff5a45d";
const receiver = {
  name: "Pessoa de Teste",
  cpfCnpj: "52998224725",
  ispb: "18236120",
  ispbName: "Banco de Teste",
};
const token = "fake-webhook-token-for-local-tests-only";
const receiptLink = "https://www.asaas.com/000/comprovantes/h/test-pix%0A";
const receiptPdfPath = "/transactionReceipt/pdf/1234567890";
const receiptPdfUrl = `https://www.asaas.com${receiptPdfPath}`;
const transferId = "transfer_test_123";
const pdf = "%PDF-1.7\n%%EOF";
const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const encode = (value: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const nexusOrigin = "https://nexus.example.com";
const user = (
  permissions = ["asaas.pix.create", "asaas.pix.read"],
  userId = "usr_test",
) => ({
  "X-Plugin-Context": encode({
    userId,
    requestId: "req_test",
    permissions,
    origin: nexusOrigin,
  }),
});
const callback = (changes: Record<string, unknown> = {}) => ({
  type: "PIX_QR_CODE",
  pixQrCode: {
    id: transactionId,
    type: "DEBIT",
    value: 48.5,
    finality: null,
    description: null,
    externalAccount: { ...receiver, cpfCnpj: "***.982.247-**" },
    ...changes,
  },
});

let db: DatabaseSync;
let env: AsaasBindings;
let decoded: Record<string, unknown>;
let balance: number;
let payResponse: () => Response;
let receiptResponse: () => Response;
let transaction: {
  status: string;
  transactionReceiptUrl: string | null;
  operationType?: string;
  type?: string;
};
const fileRequests: RequestInit[] = [];
const calls: Array<{
  path: string;
  method: string | undefined;
  body: unknown;
}> = [];
const paid = () => calls.filter((call) => call.path === "/v3/pix/qrCodes/pay");

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const name of ["0001_init.sql", "0002_withdrawal_authorization.sql"])
    db.exec(
      readFileSync(
        new URL(`../migrations/d1/${name}`, import.meta.url),
        "utf8",
      ),
    );
  db.exec(`CREATE TABLE audit_log (
    id TEXT, request_id TEXT, user_id TEXT, auth_method TEXT, action TEXT,
    resource_type TEXT, resource_id TEXT, metadata_json TEXT, created_at INTEGER
  )`);
  const database = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        bind(...params: SQLInputValue[]) {
          return {
            first: async () => statement.get(...params) ?? null,
            all: async () => ({ results: statement.all(...params) }),
            run: async () => ({
              meta: { changes: statement.run(...params).changes },
            }),
          };
        },
      };
    },
  };
  env = {
    DATABASE_PROVIDER: "d1",
    DB: database as unknown as D1Database,
    ASAAS_API_KEY: `$aact_prod_${"x".repeat(60)}`,
    ASAAS_WEBHOOK_TOKEN: token,
  };
  decoded = { canBePaid: true, value: 50, totalValue: 48.5, receiver };
  balance = 100;
  payResponse = () =>
    Response.json({
      id: transactionId,
      status: "AWAITING_CRITICAL_ACTION_AUTHORIZATION",
      value: 48.5,
    });
  transaction = { status: "DONE", transactionReceiptUrl: null };
  receiptResponse = () =>
    new Response(pdf, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  calls.length = 0;
  fileRequests.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (
        url === receiptLink ||
        url === receiptPdfUrl ||
        url === "https://www.asaas.com/receipt/file"
      ) {
        fileRequests.push(init ?? {});
        if (url === receiptLink) return receiptResponse();
        return new Response(url === receiptPdfUrl ? pdf : png);
      }
      const { pathname: path } = new URL(url);
      calls.push({
        path,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (path === "/v3/pix/qrCodes/decode") return Response.json(decoded);
      if (path === "/v3/finance/balance") return Response.json({ balance });
      if (path === "/v3/pix/qrCodes/pay") return payResponse();
      if (
        path === `/v3/pix/transactions/${transactionId}` ||
        path === `/v3/transfers/${transferId}`
      )
        return Response.json({
          id: path.startsWith("/v3/transfers/") ? transferId : transactionId,
          ...transaction,
          value: 48.5,
        });
      if (
        path.startsWith("/v3/transfers/") ||
        path.startsWith("/v3/pix/transactions/")
      )
        return Response.json(
          { errors: [{ code: "not_found" }] },
          { status: 404 },
        );
      throw new Error(`Unexpected mock Asaas endpoint: ${path}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  db.close();
});

const post = (
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = user(),
) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
const inspect = (code = payload) =>
  post("/pix/qr-codes/inspect", { payload: code });
const confirm = async (value = "48.50") => {
  const { reviewFingerprint } = (await (await inspect()).json()) as {
    reviewFingerprint: string;
  };
  return { payload, value, reviewFingerprint, confirmed: true };
};
const pay = (
  input: Record<string, unknown>,
  key = "pix-local-attempt-001",
  context = user(),
) => post("/pix/qr-codes/pay", input, { ...context, "Idempotency-Key": key });
const authorize = (body: Record<string, unknown>) =>
  post("/public/withdrawal-authorization", body, {
    "X-Plugin-Public-Context": encode({
      pluginId: "asaas",
      requestId: "req_callback",
    }),
    "asaas-access-token": token,
  });

const receiptPath = (id: string) => `/pix/transfers/${id}/receipt`;
const requestReceipt = (path: string, headers = user()) =>
  app.request(path, { headers }, env);

const createQrTransfer = async () => {
  const response = await pay(await confirm());
  expect(response.status).toBe(201);
  const { transfer } = (await response.json()) as { transfer: { id: string } };
  return transfer.id;
};

describe("Pix receipts from the statement", () => {
  const statementPath = (id: string) => `/statement/transfers/${id}/receipt`;
  const statementUser = user(["asaas.statement.read"]);

  it("downloads a Pix by key without a local transfer and exposes the same links to MCP", async () => {
    transaction = {
      status: "DONE",
      operationType: "PIX",
      transactionReceiptUrl: receiptLink,
    };
    const path = statementPath(transferId);
    const links = await requestReceipt(`${path}-link`, statementUser);
    expect(await links.json()).toEqual({
      transferId,
      receiptUrl: receiptLink,
      downloadUrl: `${nexusOrigin}/api/v1/p/asaas${path}`,
    });
    expect(links.headers.get("Cache-Control")).toBe("private, no-store");
    expect(fileRequests).toHaveLength(0);
    receiptResponse = () =>
      new Response(`<a href="${receiptPdfPath}">Baixar pdf</a>`, {
        headers: { "Content-Type": "text/html;charset=UTF-8" },
      });
    const download = await requestReceipt(path, statementUser);
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Type")).toBe("application/pdf");
    expect(await download.text()).toBe(pdf);
    expect(fileRequests).toHaveLength(2);
    expect(paid()).toHaveLength(0);
  });

  it("falls back to the Pix transaction API when the reference is not a transfer ID", async () => {
    transaction = {
      status: "DONE",
      type: "DEBIT",
      transactionReceiptUrl: receiptLink,
    };
    const response = await requestReceipt(
      statementPath(transactionId),
      statementUser,
    );
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.path)).toEqual([
      `/v3/transfers/${transactionId}`,
      `/v3/pix/transactions/${transactionId}`,
    ]);
  });

  it("requires statement read permission and rejects TED and incoming Pix", async () => {
    expect((await requestReceipt(statementPath(transferId))).status).toBe(403);
    expect(calls).toHaveLength(0);
    transaction = {
      status: "DONE",
      operationType: "TED",
      transactionReceiptUrl: receiptLink,
    };
    expect(
      (await requestReceipt(statementPath(transferId), statementUser)).status,
    ).toBe(404);
    transaction = {
      status: "DONE",
      type: "CREDIT",
      transactionReceiptUrl: receiptLink,
    };
    expect(
      (await requestReceipt(statementPath(transactionId), statementUser))
        .status,
    ).toBe(404);
    expect(fileRequests).toHaveLength(0);
  });
});

describe("Pix receipts", () => {
  it("downloads a confirmed QR Pix PDF even if the local history still shows pending", async () => {
    const id = await createQrTransfer();
    transaction.transactionReceiptUrl = receiptLink;

    const response = await requestReceipt(receiptPath(id));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe(
      `attachment; filename="comprovante-pix-${id}.pdf"`,
    );
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.text()).toBe(pdf);
    expect(fileRequests).toHaveLength(1);
    expect(new Headers(fileRequests[0]?.headers).has("access_token")).toBe(
      false,
    );
    expect(paid()).toHaveLength(1);
  });

  it("uses the transfer API for Pix by key and returns the links for MCP", async () => {
    const id = await createQrTransfer();
    db.prepare(
      "UPDATE asaas_pix_transfers SET pix_key_type=?, asaas_transfer_id=? WHERE id=?",
    ).run("CPF", transferId, id);
    transaction.transactionReceiptUrl = receiptLink;
    const response = await requestReceipt(
      `${receiptPath(id)}-link`,
      user(["asaas.pix.read"]),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      transferId: id,
      receiptUrl: receiptLink,
      downloadUrl: `${nexusOrigin}/api/v1/p/asaas${receiptPath(id)}`,
    });
    expect(calls.at(-1)?.path).toBe(`/v3/transfers/${transferId}`);
    expect(fileRequests).toHaveLength(0);

    receiptResponse = () =>
      new Response(null, {
        status: 302,
        headers: { Location: "/receipt/file" },
      });
    const file = await requestReceipt(receiptPath(id));
    expect(file.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
    expect(fileRequests).toHaveLength(2);
  });

  it("requires read permission and a matching, completed Pix with an available receipt", async () => {
    const id = await createQrTransfer();
    calls.length = 0;
    for (const path of [receiptPath(id), `${receiptPath(id)}-link`]) {
      expect(
        (await requestReceipt(path, user(["asaas.pix.create"]))).status,
      ).toBe(403);
    }
    expect((await requestReceipt(receiptPath("missing"))).status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(await (await requestReceipt(receiptPath(id))).json()).toMatchObject({
      error: { code: "ASAAS_PIX_RECEIPT_NOT_READY" },
    });
    transaction = { status: "REQUESTED", transactionReceiptUrl: receiptLink };
    expect((await requestReceipt(receiptPath(id))).status).toBe(409);
    transaction.status = "CANCELLED";
    expect(await (await requestReceipt(receiptPath(id))).json()).toMatchObject({
      error: { code: "ASAAS_PIX_RECEIPT_UNAVAILABLE" },
    });
    expect(fileRequests).toHaveLength(0);
  });

  it("rejects a non-file response and does not follow redirects outside Asaas", async () => {
    const id = await createQrTransfer();
    transaction.transactionReceiptUrl = receiptLink;
    receiptResponse = () =>
      new Response("<html>Receipt page</html>", {
        headers: { "Content-Type": "application/pdf" },
      });
    expect(await (await requestReceipt(receiptPath(id))).json()).toMatchObject({
      error: { code: "ASAAS_PIX_RECEIPT_UNSUPPORTED" },
    });
    receiptResponse = () =>
      Response.redirect("https://example.invalid/receipt");
    const fetchCalls = vi.mocked(fetch).mock.calls.length;
    expect(await (await requestReceipt(receiptPath(id))).json()).toMatchObject({
      error: { code: "ASAAS_PIX_RECEIPT_DOWNLOAD_FAILED" },
    });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.slice(fetchCalls)
        .map(([url]) => url),
    ).toEqual([
      `https://api.asaas.com/v3/pix/transactions/${transactionId}`,
      receiptLink,
    ]);
  });
});

describe("Pix Copia e Cola", () => {
  it("decodes without paying and shows the bank, masked document and total with adjustments", async () => {
    const result = await inspect(`  ${payload}\n`);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      valueCents: 4850,
      reviewFingerprint: expect.any(String),
      recipient: {
        ownerName: receiver.name,
        ownerDocument: "***.***.***-25",
        institutionName: receiver.ispbName,
      },
    });
    expect(calls).toEqual([
      {
        path: "/v3/pix/qrCodes/decode",
        method: "POST",
        body: {
          payload,
          expectedPaymentDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
        },
      },
    ]);
  });

  it("supports an open amount and only pays after explicit confirmation", async () => {
    decoded = { ...decoded, totalValue: 0, canBePaidWithDifferentValue: true };
    expect(await (await inspect()).json()).toMatchObject({ valueCents: null });
    const input = await confirm("12.34");
    expect((await pay({ ...input, confirmed: false })).status).toBe(422);
    expect(paid()).toHaveLength(0);
    expect((await pay(input)).status).toBe(201);
    expect(paid()[0]?.body).toEqual({ qrCode: { payload }, value: 12.34 });
  });

  it("rejects insufficient permissions, incomplete codes, unpayable codes and cash withdrawals", async () => {
    expect(
      (await post("/pix/qr-codes/inspect", { payload }, user([]))).status,
    ).toBe(403);
    expect((await pay({ payload }, undefined, user([]))).status).toBe(403);
    expect((await inspect("not a Pix code")).status).toBe(422);
    expect(calls).toHaveLength(0);
    decoded = { ...decoded, canBePaid: false };
    expect(await (await inspect()).json()).toMatchObject({
      error: { code: "PIX_QR_CODE_NOT_PAYABLE" },
    });
    decoded = { ...decoded, canBePaid: true, finality: "WITHDRAWAL" };
    expect(await (await inspect()).json()).toMatchObject({
      error: { code: "PIX_QR_CODE_UNSUPPORTED" },
    });
    expect(paid()).toHaveLength(0);
  });

  it("requires a new review when the recipient or total changes and rejects tampering with a fixed amount", async () => {
    const input = await confirm();
    expect(await (await pay({ ...input, value: "1.00" })).json()).toMatchObject(
      { error: { code: "PIX_VALUE_INVALID" } },
    );
    expect(
      await (await pay(input, undefined, user(undefined, "usr_other"))).json(),
    ).toMatchObject({ error: { code: "PIX_QR_CODE_REVIEW_CHANGED" } });
    decoded = {
      ...decoded,
      receiver: { ...receiver, name: "Outro favorecido" },
    };
    expect(await (await pay(input)).json()).toMatchObject({
      error: { code: "PIX_QR_CODE_REVIEW_CHANGED" },
    });
    decoded = { ...decoded, receiver, totalValue: 49 };
    expect(await (await pay(input)).json()).toMatchObject({
      error: { code: "PIX_QR_CODE_REVIEW_CHANGED" },
    });
    expect(paid()).toHaveLength(0);
  });

  it("rejects insufficient balance before calling the payment endpoint", async () => {
    const input = await confirm();
    balance = 48.49;
    expect(await (await pay(input)).json()).toMatchObject({
      error: { code: "INSUFFICIENT_BALANCE" },
    });
    expect(paid()).toHaveLength(0);
  });

  it("pays once for concurrent retries, preserves only the record and refreshes the Pix transaction", async () => {
    const input = await confirm();
    const results = await Promise.all([pay(input), pay(input)]);
    expect(results.map((response) => response.status).sort()).toEqual([
      200, 201,
    ]);
    const created = (await results
      .find((response) => response.status === 201)!
      .json()) as {
      transfer: { id: string; pixKeyType: string; asaasTransferId: string };
    };
    expect(created.transfer).toMatchObject({
      pixKeyType: "COPY_PASTE",
      asaasTransferId: transactionId,
    });
    expect(
      JSON.stringify(db.prepare("SELECT * FROM asaas_pix_transfers").all()),
    ).not.toContain(payload);
    expect(
      JSON.stringify(db.prepare("SELECT * FROM asaas_pix_transfers").all()),
    ).not.toContain(receiver.cpfCnpj);
    expect(await (await pay({ ...input, value: "1.00" })).json()).toMatchObject(
      { error: { code: "IDEMPOTENCY_KEY_REUSED" } },
    );
    const refreshed = await app.request(
      `/pix/transfers/${created.transfer.id}`,
      { headers: user() },
      env,
    );
    expect(await refreshed.json()).toMatchObject({
      transfer: { status: "DONE" },
    });
    expect(paid()).toHaveLength(1);
  });

  it("does not retry a payment with a missing response or an unknown result", async () => {
    const input = await confirm();
    payResponse = () => {
      throw new Error("simulated timeout");
    };
    expect(await (await pay(input)).json()).toMatchObject({
      error: { code: "ASAAS_TRANSFER_OUTCOME_UNKNOWN" },
    });
    expect(await (await pay(input)).json()).toMatchObject({
      replayed: true,
      transfer: { status: "UNKNOWN" },
    });
    expect(paid()).toHaveLength(1);
  });

  it("authorizes only a registered Pix QR debit with matching identity and value", async () => {
    expect(await (await authorize(callback())).json()).toMatchObject({
      status: "REFUSED",
    });
    expect((await pay(await confirm())).status).toBe(201);
    expect(
      await (await authorize(callback({ finality: "CHANGE" }))).json(),
    ).toMatchObject({ status: "REFUSED" });
    expect(await (await authorize(callback())).json()).toEqual({
      status: "APPROVED",
    });
    expect(
      await (await authorize(callback({ value: 49 }))).json(),
    ).toMatchObject({ status: "REFUSED" });
    expect(
      await (
        await authorize(
          callback({
            externalAccount: { ...receiver, cpfCnpj: "***.000.000-**" },
          }),
        )
      ).json(),
    ).toMatchObject({ status: "REFUSED" });
  });
});
