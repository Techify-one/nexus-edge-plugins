import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleDollarSign, Download, RefreshCw, Send } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfigurableDataTable } from "../../.marketplace/frontend/src/components/ui/configurable-data-table.js";
import {
  Badge,
  Button,
  Card,
  DataValue,
  Input,
  Label,
  MetricCard,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
} from "../../.marketplace/frontend/src/components/ui/index.js";
import { Modal } from "../../.marketplace/frontend/src/components/ui/modal.js";
import { can } from "../../.marketplace/frontend/src/lib/ability.js";
import {
  ApiError,
  idempotencyKey,
} from "../../.marketplace/frontend/src/lib/api/core-client.js";
import { useI18n } from "../../.marketplace/frontend/src/i18n/index.js";
import { asaasApi, formatCurrency, formatDate } from "./api-client.js";
import type {
  PixDestinationType,
  PixKeyType,
  PixQrCodeReview,
  PixRecipient,
  PixTransfer,
} from "./types.js";

const transferTone = (
  status: string,
): "neutral" | "success" | "warning" | "danger" => {
  if (status === "DONE") return "success";
  if (["FAILED", "CANCELLED", "REFUSED"].includes(status)) return "danger";
  if (["UNKNOWN", "SUBMITTING"].includes(status)) return "warning";
  return "neutral";
};

const authorizationTone = (
  status: PixTransfer["authorizationStatus"],
): "neutral" | "success" | "danger" => {
  if (status === "APPROVED") return "success";
  if (status === "REFUSED") return "danger";
  return "neutral";
};

const localizedAmount = (value: string): number => {
  const compact = value.trim().replace(/\s/gu, "");
  const comma = compact.lastIndexOf(",");
  const dot = compact.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    const thousands = decimal === "," ? /\./gu : /,/gu;
    return Number(compact.replace(thousands, "").replace(decimal, "."));
  }
  return Number(compact.replace(",", "."));
};

type PixDraft = {
  numericAmount: number;
  pixAddressKey: string;
  pixAddressKeyType: PixKeyType;
  description?: string | undefined;
};

type PixReview =
  | (PixDraft & {
      kind: "key";
      recipient: PixRecipient & { pixKeyMasked: string };
    })
  | {
      kind: "code";
      numericAmount: number;
      payload: string;
      recipient: PixRecipient;
      reviewFingerprint: string;
      attemptKey: string;
      description?: string | undefined;
    };

export default function AsaasPixPage() {
  const { locale, t } = useI18n();
  const client = useQueryClient();
  const [keyType, setKeyType] = useState<PixDestinationType>("CPF");
  const [pixCode, setPixCode] = useState("");
  const [decodedCode, setDecodedCode] = useState<
    (PixQrCodeReview & { payload: string }) | null
  >(null);
  const isCopyPaste = keyType === "COPY_PASTE";
  const [pixKey, setPixKey] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [lastTransfer, setLastTransfer] = useState<PixTransfer | null>(null);
  const [review, setReview] = useState<PixReview | null>(null);
  const uncertainCodes = useRef(new Set<string>());
  const balance = useQuery({
    queryKey: ["asaas", "balance"],
    queryFn: asaasApi.balance,
    enabled: can("asaas.balance.read"),
    retry: false,
  });
  const transfers = useQuery({
    queryKey: ["asaas", "pix-transfers"],
    queryFn: asaasApi.transfers,
    enabled: can("asaas.pix.read"),
    retry: false,
  });
  const decodeCode = useMutation({
    mutationFn: async (payload: string) => ({
      ...(await asaasApi.inspectPixQrCode(payload)),
      payload,
    }),
    onSuccess: (decoded) => {
      setDecodedCode(decoded);
      setAmount(
        decoded.valueCents === null
          ? ""
          : (decoded.valueCents / 100).toFixed(2),
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const reviewPix = useMutation({
    mutationFn: async (input: PixDraft): Promise<PixReview> => {
      const { recipient } = await asaasApi.inspectPixKey(input);
      return { kind: "key", ...input, recipient };
    },
    onSuccess: setReview,
    onError: (error: Error) => toast.error(error.message),
  });
  const sendPix = useMutation({
    mutationFn: (input: PixReview) =>
      input.kind === "code"
        ? asaasApi.payPixQrCode(
            {
              payload: input.payload,
              value: input.numericAmount.toFixed(2),
              reviewFingerprint: input.reviewFingerprint,
              description: input.description,
            },
            input.attemptKey,
          )
        : asaasApi.sendPix({
            value: input.numericAmount.toFixed(2),
            pixAddressKey: input.pixAddressKey,
            pixAddressKeyType: input.pixAddressKeyType,
            description: input.description,
          }),
    onSuccess: (result, input) => {
      const { transfer } = result;
      if (input.kind === "code") {
        if (["UNKNOWN", "SUBMITTING"].includes(transfer.status)) {
          uncertainCodes.current.add(input.payload);
        } else {
          uncertainCodes.current.delete(input.payload);
        }
      }
      setReview(null);
      setLastTransfer(transfer);
      setPixKey("");
      setPixCode("");
      setDecodedCode(null);
      setAmount("");
      setDescription("");
      if (["UNKNOWN", "SUBMITTING"].includes(transfer.status)) {
        toast.warning(t("errors.ASAAS_TRANSFER_OUTCOME_UNKNOWN"));
      } else if (["REFUSED", "FAILED", "CANCELLED"].includes(transfer.status)) {
        toast.error(t("asaas.pix.notCompleted"));
      } else {
        toast.success(t("asaas.pix.submitted"));
      }
      void client.invalidateQueries({ queryKey: ["asaas", "balance"] });
      void client.invalidateQueries({ queryKey: ["asaas", "pix-transfers"] });
    },
    onError: (error: Error, input) => {
      const code = error instanceof ApiError ? error.code : undefined;
      if (input.kind === "code" && code === "PIX_QR_CODE_REVIEW_CHANGED") {
        setReview(null);
        setDecodedCode(null);
        setAmount("");
      }
      if (
        input.kind === "code" &&
        (!code ||
          code === "ASAAS_TRANSFER_OUTCOME_UNKNOWN" ||
          (error instanceof ApiError && error.status >= 500))
      ) {
        uncertainCodes.current.add(input.payload);
        setReview(null);
        toast.error(t("errors.ASAAS_TRANSFER_OUTCOME_UNKNOWN"));
        void client.invalidateQueries({ queryKey: ["asaas", "balance"] });
        void client.invalidateQueries({ queryKey: ["asaas", "pix-transfers"] });
      } else {
        toast.error(error.message);
      }
    },
  });
  const downloadReceipt = useMutation({
    mutationFn: async (id: string) => {
      try {
        await asaasApi.downloadReceipt(id);
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          ![
            "ASAAS_PIX_RECEIPT_UNSUPPORTED",
            "ASAAS_PIX_RECEIPT_DOWNLOAD_FAILED",
          ].includes(error.code)
        )
          throw error;
        const { receiptUrl } = await asaasApi.receiptLink(id);
        toast.error(error.message, {
          action: {
            label: t("asaas.pix.openReceipt"),
            onClick: () =>
              window.open(receiptUrl, "_blank", "noopener,noreferrer"),
          },
        });
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const refreshTransfer = useMutation({
    mutationFn: asaasApi.refreshTransfer,
    onSuccess: ({ transfer }) => {
      setLastTransfer((current) =>
        current?.id === transfer.id ? transfer : current,
      );
      void client.invalidateQueries({ queryKey: ["asaas", "pix-transfers"] });
      toast.success(t("asaas.pix.statusUpdated"));
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const canDownloadReceipt = (transfer: PixTransfer) =>
    can("asaas.pix.read") &&
    Boolean(transfer.asaasTransferId) &&
    !["FAILED", "CANCELLED", "REFUSED"].includes(transfer.status);

  const receiptButton = (transfer: PixTransfer, compact = false) => (
    <Button
      variant={compact ? "ghost" : "secondary"}
      className={compact ? "px-2" : "mt-3"}
      busy={
        downloadReceipt.isPending && downloadReceipt.variables === transfer.id
      }
      onClick={() => downloadReceipt.mutate(transfer.id)}
      aria-label={t("asaas.pix.downloadReceipt")}
      title={t("asaas.pix.downloadReceipt")}
    >
      <Download className="h-4 w-4" />
      {!compact && t("asaas.pix.downloadReceipt")}
    </Button>
  );

  return (
    <>
      <PageHeader
        title={t("asaas.pix.title")}
        description={t("asaas.pix.description")}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.55fr)]">
        {can("asaas.pix.create") && (
          <Card>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (isCopyPaste && uncertainCodes.current.has(pixCode.trim())) {
                  toast.error(t("errors.ASAAS_TRANSFER_OUTCOME_UNKNOWN"));
                  return;
                }
                if (isCopyPaste && !decodedCode) {
                  decodeCode.mutate(pixCode.trim());
                  return;
                }
                const numericAmount = localizedAmount(amount);
                if (!Number.isFinite(numericAmount) || numericAmount < 0.01) {
                  toast.error(t("asaas.pix.amountInvalid"));
                  return;
                }
                if (keyType === "COPY_PASTE") {
                  if (!decodedCode) return;
                  setReview({
                    kind: "code",
                    ...decodedCode,
                    numericAmount:
                      decodedCode.valueCents === null
                        ? numericAmount
                        : decodedCode.valueCents / 100,
                    description: description.trim() || undefined,
                    attemptKey: idempotencyKey(),
                  });
                  return;
                }
                reviewPix.mutate({
                  numericAmount,
                  pixAddressKey: pixKey,
                  pixAddressKeyType: keyType,
                  description: description.trim() || undefined,
                });
              }}
            >
              <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                <div>
                  <Label htmlFor="asaas-pix-type">
                    {t("asaas.pix.keyType")}
                  </Label>
                  <Select
                    id="asaas-pix-type"
                    value={keyType}
                    disabled={decodeCode.isPending || reviewPix.isPending}
                    onChange={(event) => {
                      const type = event.target.value as PixDestinationType;
                      if (type === "COPY_PASTE" || isCopyPaste) {
                        setAmount("");
                        setDecodedCode(null);
                      }
                      setKeyType(type);
                    }}
                  >
                    <option value="CPF">CPF</option>
                    <option value="CNPJ">CNPJ</option>
                    <option value="EMAIL">E-mail</option>
                    <option value="PHONE">{t("asaas.pix.phone")}</option>
                    <option value="EVP">{t("asaas.pix.randomKey")}</option>
                    <option value="COPY_PASTE">
                      {t("asaas.pix.copyPaste")}
                    </option>
                  </Select>
                </div>
                {isCopyPaste ? (
                  <div>
                    <Label htmlFor="asaas-pix-code">
                      {t("asaas.pix.copyPaste")}
                    </Label>
                    <Textarea
                      id="asaas-pix-code"
                      value={pixCode}
                      onChange={(event) => {
                        setPixCode(event.target.value);
                        setDecodedCode(null);
                        setAmount("");
                      }}
                      placeholder={t("asaas.pix.pasteCode")}
                      disabled={decodeCode.isPending}
                      maxLength={1024}
                      spellCheck={false}
                      autoComplete="off"
                      required
                    />
                  </div>
                ) : (
                  <div>
                    <Label htmlFor="asaas-pix-key">{t("asaas.pix.key")}</Label>
                    <Input
                      id="asaas-pix-key"
                      value={pixKey}
                      onChange={(event) => setPixKey(event.target.value)}
                      required
                      maxLength={254}
                      autoComplete="off"
                    />
                  </div>
                )}
              </div>
              {decodedCode && (
                <p className="text-sm" aria-live="polite">
                  {t("asaas.pix.recipient")}:{" "}
                  <strong>{decodedCode.recipient.ownerName}</strong>
                  {" · "}
                  {decodedCode.recipient.institutionName}
                </p>
              )}
              {(!isCopyPaste || decodedCode) && (
                <div>
                  <Label htmlFor="asaas-pix-value">
                    {t("asaas.pix.amount")}
                  </Label>
                  <Input
                    id="asaas-pix-value"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    inputMode="decimal"
                    readOnly={isCopyPaste && decodedCode?.valueCents != null}
                    placeholder="0,00"
                    required
                    autoComplete="off"
                  />
                </div>
              )}
              <div>
                <Label htmlFor="asaas-pix-description">
                  {t("asaas.pix.transferDescription")}
                </Label>
                <Textarea
                  id="asaas-pix-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={120}
                />
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                {t("asaas.pix.warning")}
              </div>
              <Button
                busy={reviewPix.isPending || decodeCode.isPending}
                disabled={
                  isCopyPaste
                    ? !pixCode.trim() ||
                      (decodedCode !== null && !amount.trim())
                    : !pixKey.trim() || !amount.trim()
                }
              >
                <Send className="h-4 w-4" />
                {t(
                  isCopyPaste && !decodedCode
                    ? "asaas.pix.validateCode"
                    : "asaas.pix.reviewAndSend",
                )}
              </Button>
            </form>
          </Card>
        )}
        <div className="space-y-4">
          {can("asaas.balance.read") &&
            (balance.isPending ? (
              <Skeleton className="h-28" />
            ) : (
              <MetricCard
                label={t("asaas.availableBalance")}
                value={
                  balance.data
                    ? formatCurrency(locale, balance.data.balance)
                    : "–"
                }
                tone="success"
              />
            ))}
          {lastTransfer && (
            <Card>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CircleDollarSign className="h-5 w-5 text-indigo-700" />
                  <h2 className="font-semibold">
                    {t("asaas.pix.lastSubmission")}
                  </h2>
                </div>
                <Badge tone={transferTone(lastTransfer.status)}>
                  {lastTransfer.status}
                </Badge>
              </div>
              <p className="mt-3 text-sm text-slate-500">
                {lastTransfer.pixKeyMasked}
              </p>
              <p className="mt-1 text-xl font-bold">
                {formatCurrency(locale, lastTransfer.valueCents / 100)}
              </p>
              <div className="mt-3 flex items-center gap-2 text-sm text-slate-500">
                <span>{t("asaas.pix.authorization")}</span>
                <Badge
                  tone={authorizationTone(lastTransfer.authorizationStatus)}
                >
                  {t(
                    `asaas.pix.authorization.${lastTransfer.authorizationStatus}`,
                  )}
                </Badge>
              </div>
              {canDownloadReceipt(lastTransfer) && receiptButton(lastTransfer)}
            </Card>
          )}
        </div>
      </div>
      {can("asaas.pix.read") && (
        <div className="mt-5">
          <h2 className="mb-3 text-lg font-semibold">
            {t("asaas.pix.history")}
          </h2>
          {transfers.isPending ? (
            <Skeleton className="h-64" />
          ) : (
            <ConfigurableDataTable
              tableId="plugin.asaas.pix_transfers"
              rows={transfers.data?.items ?? []}
              onOpen={setLastTransfer}
              emptyTitle={t("asaas.pix.empty")}
              emptyDescription={t("asaas.pix.emptyDescription")}
              columns={[
                {
                  key: "created_at",
                  label: t("common.date"),
                  render: (row) => formatDate(locale, row.createdAt),
                  sortValue: (row) => String(row.createdAt),
                  size: 170,
                  minSize: 120,
                  maxSize: 280,
                },
                {
                  key: "pix_key",
                  label: t("asaas.pix.destination"),
                  render: (row) =>
                    `${row.pixKeyType === "COPY_PASTE" ? t("asaas.pix.copyPaste") : row.pixKeyType} · ${row.pixKeyMasked}`,
                  sortValue: (row) => `${row.pixKeyType}-${row.pixKeyMasked}`,
                  size: 260,
                  minSize: 170,
                  maxSize: 520,
                },
                {
                  key: "value",
                  label: t("asaas.pix.amount"),
                  render: (row) => (
                    <DataValue tone="warning">
                      {formatCurrency(locale, row.valueCents / 100)}
                    </DataValue>
                  ),
                  sortValue: (row) => row.valueCents,
                  size: 170,
                  minSize: 130,
                  maxSize: 260,
                },
                {
                  key: "description",
                  label: t("asaas.pix.transferDescription"),
                  render: (row) => row.description || "–",
                  sortValue: (row) => row.description || "",
                  size: 280,
                  minSize: 160,
                  maxSize: 620,
                },
                {
                  key: "authorization_status",
                  label: t("asaas.pix.authorization"),
                  render: (row) => (
                    <Badge tone={authorizationTone(row.authorizationStatus)}>
                      {t(`asaas.pix.authorization.${row.authorizationStatus}`)}
                    </Badge>
                  ),
                  sortValue: (row) => row.authorizationStatus,
                  size: 170,
                  minSize: 130,
                  maxSize: 260,
                },
                {
                  key: "status",
                  label: t("common.status"),
                  render: (row) => (
                    <Badge tone={transferTone(row.status)}>{row.status}</Badge>
                  ),
                  sortValue: (row) => row.status,
                  size: 150,
                  minSize: 110,
                  maxSize: 240,
                },
              ]}
              actions={(row) =>
                row.asaasTransferId ? (
                  <>
                    {canDownloadReceipt(row) && receiptButton(row, true)}
                    <Button
                      variant="ghost"
                      className="px-2"
                      busy={refreshTransfer.isPending}
                      onClick={() => refreshTransfer.mutate(row.id)}
                      aria-label={t("asaas.pix.refreshStatus")}
                      title={t("asaas.pix.refreshStatus")}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                  </>
                ) : null
              }
            />
          )}
        </div>
      )}
      <Modal
        open={review !== null}
        onOpenChange={(open) => {
          if (!open && !sendPix.isPending) setReview(null);
        }}
        title={t("asaas.pix.confirmationTitle")}
        description={t("asaas.pix.confirmationDescription")}
      >
        {review && (
          <div className="space-y-5">
            <dl className="grid gap-3 rounded-xl border bg-slate-50 p-4 text-sm dark:bg-slate-900 sm:grid-cols-2">
              <div>
                <dt className="text-slate-500">{t("asaas.pix.amount")}</dt>
                <dd className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
                  {formatCurrency(locale, review.numericAmount)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{t("asaas.pix.recipient")}</dt>
                <dd className="mt-1 font-semibold text-slate-900 dark:text-slate-100">
                  {review.recipient.ownerName}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{t("asaas.pix.document")}</dt>
                <dd className="mt-1 font-medium">
                  {review.recipient.ownerDocument}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{t("asaas.pix.institution")}</dt>
                <dd className="mt-1 font-medium">
                  {review.recipient.institutionName}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-slate-500">{t("asaas.pix.destination")}</dt>
                <dd className="mt-1 font-medium">
                  {review.kind === "code"
                    ? t("asaas.pix.copyPaste")
                    : `${review.pixAddressKeyType} · ${review.recipient.pixKeyMasked}`}
                </dd>
              </div>
            </dl>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              {t("asaas.pix.warning")}
            </div>
            <div className="flex justify-end gap-3">
              <Button
                variant="secondary"
                disabled={sendPix.isPending}
                onClick={() => setReview(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                busy={sendPix.isPending}
                onClick={() => sendPix.mutate(review)}
              >
                <Send className="h-4 w-4" />
                {t("asaas.pix.confirmAndSend")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
