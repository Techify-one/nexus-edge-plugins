import { AsaasApiError } from "./asaas-client.js";

const MAX_BYTES = 10 * 1024 * 1024;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

const downloadError = () =>
  new AsaasApiError(
    "ASAAS_PIX_RECEIPT_DOWNLOAD_FAILED",
    "The Asaas receipt could not be downloaded.",
  );

export const receiptUrl = (value: string, base?: URL): URL => {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw downloadError();
  }
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !(url.hostname === "asaas.com" || url.hostname.endsWith(".asaas.com"))
  )
    throw downloadError();
  return url;
};

const receiptFormat = (bytes: Uint8Array) => {
  const matches = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);

  if (matches([0x25, 0x50, 0x44, 0x46, 0x2d]))
    return { type: "application/pdf", extension: "pdf" };
  if (matches([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return { type: "image/png", extension: "png" };
  if (matches([0xff, 0xd8, 0xff]))
    return { type: "image/jpeg", extension: "jpg" };
  if (matches([0x52, 0x49, 0x46, 0x46]) && matches([0x57, 0x45, 0x42, 0x50], 8))
    return { type: "image/webp", extension: "webp" };
  return null;
};

const readReceipt = async (response: Response) => {
  if (
    !response.body ||
    Number(response.headers.get("Content-Length")) > MAX_BYTES
  ) {
    void response.body?.cancel().catch(() => {});
    throw downloadError();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw downloadError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
};

export async function downloadPixReceipt(link: string, transferId: string) {
  try {
    let url = receiptUrl(link);
    const signal = AbortSignal.timeout(15_000);
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      // Receipt links come from the Asaas API, but the file request never gets the API token.
      const response = await fetch(url.href, {
        redirect: "manual",
        cache: "no-store",
        signal,
        headers: {
          Accept: "application/pdf,image/png,image/jpeg,image/webp,*/*;q=0.5",
        },
      });
      if (response.status === 200) {
        const bytes = await readReceipt(response);
        const format = receiptFormat(bytes);
        if (!format)
          throw new AsaasApiError(
            "ASAAS_PIX_RECEIPT_UNSUPPORTED",
            "Asaas did not return the receipt as a PDF or supported image.",
          );
        const filenameId = transferId.replace(/[^A-Za-z0-9_-]/gu, "");
        return new Response(bytes, {
          headers: {
            "Content-Type": format.type,
            "Content-Disposition": `attachment; filename="comprovante-pix-${filenameId}.${format.extension}"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      void response.body?.cancel().catch(() => {});
      const location = response.headers.get("Location");
      if (!REDIRECT_STATUSES.includes(response.status) || !location) break;
      url = receiptUrl(location, url);
    }
  } catch (error) {
    if (error instanceof AsaasApiError) throw error;
  }
  throw downloadError();
}
