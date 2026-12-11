import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadPixReceipt } from "../src/pix-receipt.js";

const page = "https://www.asaas.com/000/comprovantes/h/test-token%0A";
const path = "/transactionReceipt/pdf/1234567890123456";
const direct = new URL(path, page).href;
const pdf = "%PDF-1.4\n%%EOF";
const transferId = "test-transfer-001";
const htmlResponse = (html: string) =>
  new Response(html, {
    headers: { "Content-Type": "text/html;charset=UTF-8" },
  });
const setup = (...responses: Response[]) => {
  const fetch = vi.fn((_url: string, _options: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected receipt request");
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("Asaas receipt page downloads", () => {
  it.each([path, direct])(
    "downloads the official PDF linked by the receipt page (%s)",
    async (href) => {
      const fetch = setup(
        htmlResponse(
          `<a class="mdl-button primary-button" href="${href}">Baixar pdf</a>`,
        ),
        new Response(pdf),
      );
      const response = await downloadPixReceipt(page, transferId);
      expect(await response.text()).toBe(pdf);
      expect(response.headers.get("Content-Type")).toBe("application/pdf");
      expect(response.headers.get("Content-Disposition")).toBe(
        `attachment; filename="comprovante-pix-${transferId}.pdf"`,
      );
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([page, direct]);
      for (const [, options] of fetch.mock.calls) {
        const headers = new Headers(options.headers);
        expect(headers.has("access_token")).toBe(false);
        expect(headers.has("Cookie")).toBe(false);
        expect(options.redirect).toBe("manual");
      }
    },
  );

  it.each([
    `<a href="https://example.invalid${path}">外</a>`,
    `<a href="https://other.asaas.com${path}">PDF</a>`,
    `<a href="${path}?other=1">PDF</a>`,
    `<a data-href="${path}">PDF</a>`,
    `<a title='foo href="${path}"'>PDF</a>`,
    `<!-- <a href="${path}">PDF</a> --><script>const fake = '<a href="${path}">PDF</a>'</script>`,
    `<a href="${path}">PDF</a><a href="/transactionReceipt/pdf/987">Outro</a>`,
  ])("does not fetch an untrusted or ambiguous link: %s", async (html) => {
    const fetch = setup(htmlResponse(html));
    await expect(downloadPixReceipt(page, transferId)).rejects.toMatchObject({
      code: "ASAAS_PIX_RECEIPT_UNSUPPORTED",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not scrape unrelated Asaas HTML pages", async () => {
    const fetch = setup(htmlResponse(`<a href="${path}">PDF</a>`));
    await expect(
      downloadPixReceipt("https://www.asaas.com/login", transferId),
    ).rejects.toMatchObject({ code: "ASAAS_PIX_RECEIPT_UNSUPPORTED" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a PDF endpoint that returns another HTML page", async () => {
    const html = htmlResponse(`<a href='${path}'>PDF</a>`);
    const fetch = setup(html, htmlResponse(`<a href='${path}'>PDF</a>`));
    await expect(downloadPixReceipt(page, transferId)).rejects.toMatchObject({
      code: "ASAAS_PIX_RECEIPT_UNSUPPORTED",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not follow redirects from a scraped PDF outside the receipt endpoint", async () => {
    const fetch = setup(
      htmlResponse(`<a href="${path}">PDF</a>`),
      Response.redirect("https://www.asaas.com/login"),
    );
    await expect(downloadPixReceipt(page, transferId)).rejects.toMatchObject({
      code: "ASAAS_PIX_RECEIPT_DOWNLOAD_FAILED",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
