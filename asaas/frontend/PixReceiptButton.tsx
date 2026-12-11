import { useMutation } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../.marketplace/frontend/src/components/ui/index.js";
import { useI18n } from "../../.marketplace/frontend/src/i18n/index.js";
import { ApiError } from "../../.marketplace/frontend/src/lib/api/core-client.js";
import { asaasApi, type ReceiptSource } from "./api-client.js";

export function PixReceiptButton({
  id,
  source,
  compact = false,
}: {
  id: string;
  source: ReceiptSource;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const download = useMutation({
    mutationFn: async () => {
      try {
        await asaasApi.downloadReceipt(id, source);
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          ![
            "ASAAS_PIX_RECEIPT_UNSUPPORTED",
            "ASAAS_PIX_RECEIPT_DOWNLOAD_FAILED",
          ].includes(error.code)
        )
          throw error;
        const { receiptUrl } = await asaasApi.receiptLink(id, source);
        toast.error(error.message, {
          duration: Infinity,
          closeButton: true,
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
  const label = t("asaas.pix.downloadReceipt");
  return (
    <Button
      variant={compact ? "ghost" : "secondary"}
      className={compact ? "px-2" : "mt-3"}
      busy={download.isPending}
      onClick={() => download.mutate()}
      aria-label={label}
      title={label}
    >
      <Download className="h-4 w-4" />
      {!compact && label}
    </Button>
  );
}
