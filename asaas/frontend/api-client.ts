import {
  ApiError,
  api,
  apiFile,
  idempotencyKey,
} from "../../.marketplace/frontend/src/lib/api/core-client.js";
import type {
  BalanceResponse,
  PixKeyType,
  PixQrCodeReview,
  PixTransfer,
  StatementResponse,
} from "./types.js";

const base = "/api/v1/p/asaas";

export const asaasApi = {
  balance: () => api<BalanceResponse>(`${base}/balance`),
  statement: (query: URLSearchParams) =>
    api<StatementResponse>(`${base}/statement?${query.toString()}`),
  validateConnection: (apiKey: string) =>
    api<{ ok: boolean; personType: "FISICA"; balance: number }>(
      `${base}/connection/validate`,
      {
        method: "POST",
        body: JSON.stringify({ apiKey }),
      },
    ),
  testConnection: () =>
    api<{ ok: boolean; personType: "FISICA"; balance: number }>(
      `${base}/connection`,
    ),
  inspectPixKey: (input: {
    pixAddressKey: string;
    pixAddressKeyType: PixKeyType;
  }) =>
    api<{
      recipient: {
        ownerName: string;
        ownerDocument: string;
        institutionName: string;
        pixKeyType: PixKeyType;
        pixKeyMasked: string;
      };
    }>(`${base}/pix/address-keys/inspect`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  inspectPixQrCode: (payload: string) =>
    api<PixQrCodeReview>(`${base}/pix/qr-codes/inspect`, {
      method: "POST",
      body: JSON.stringify({ payload }),
    }),
  payPixQrCode: (
    input: {
      payload: string;
      value: string;
      reviewFingerprint: string;
      description?: string | undefined;
    },
    attemptKey: string,
  ) =>
    api<{ transfer: PixTransfer; replayed: boolean }>(
      `${base}/pix/qr-codes/pay`,
      {
        method: "POST",
        headers: { "Idempotency-Key": attemptKey },
        body: JSON.stringify({ ...input, confirmed: true }),
      },
    ),
  transfers: () =>
    api<{ items: PixTransfer[] }>(`${base}/pix/transfers?limit=50`),
  refreshTransfer: (id: string) =>
    api<{ transfer: PixTransfer }>(
      `${base}/pix/transfers/${encodeURIComponent(id)}`,
    ),
  receiptLink: (id: string) =>
    api<{ transferId: string; receiptUrl: string; downloadUrl: string }>(
      `${base}/pix/transfers/${encodeURIComponent(id)}/receipt-link`,
    ),
  downloadReceipt: async (id: string) => {
    const file = await apiFile(
      `${base}/pix/transfers/${encodeURIComponent(id)}/receipt`,
    );
    const extensions: Record<string, string> = {
      "application/pdf": "pdf",
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
    };
    const extension = extensions[file.type];
    if (!extension)
      throw new ApiError(
        502,
        "ASAAS_PIX_RECEIPT_UNSUPPORTED",
        "Invalid receipt format.",
      );
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `comprovante-pix-${id}.${extension}`;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  },
  sendPix: (input: {
    value: string;
    pixAddressKey: string;
    pixAddressKeyType: PixKeyType;
    description?: string | undefined;
  }) =>
    api<{ transfer: PixTransfer; replayed: boolean }>(`${base}/pix/transfers`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey() },
      body: JSON.stringify({ ...input, confirmed: true }),
    }),
};

export const formatCurrency = (locale: string, value: number): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "BRL",
  }).format(value);

export const formatDate = (locale: string, value: string | number): string => {
  const parsed =
    typeof value === "number"
      ? new Date(value)
      : /^\d{4}-\d{2}-\d{2}$/u.test(value)
        ? new Date(`${value}T12:00:00`)
        : new Date(value);
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(parsed);
};
