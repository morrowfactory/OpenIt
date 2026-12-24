import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useI18n } from "@/i18n";
import { ui } from "@/i18n/ui";
import { LARGE_FILE_BYTES } from "@/lib/fileMetadata";

export type BatchProgress = { current: number; total: number };

type Props = {
  size?: number;
  title?: string;
  batches?: BatchProgress;
  percent?: number;
  slowHint?: string;
  onCancel?: () => void;
};

export default function ParseProgress({ size = 0, title, batches, percent: progress, slowHint, onCancel }: Props) {
  const { t, language } = useI18n();
  // Batch sizes vary. Report completed batches, never an estimate of time remaining.
  const percent = batches ? Math.floor(100 * batches.current / batches.total) : progress ?? null;
  const label = batches ? ui("已完成批次") : title || t("home.parsingFile");
  const hint = size >= LARGE_FILE_BYTES ? ui("文件较大，解析需要一些时间，请耐心等待。") : slowHint;
  return (
    <div className="mx-auto w-full max-w-md space-y-2.5 text-start text-sm [overflow-wrap:anywhere]">
      <div role="status" className="space-y-2">
        {batches && title && <p className="font-semibold">{title}</p>}
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 font-medium">
          <span>{label} {batches && <bdi dir="ltr">{batches.current} / {batches.total}</bdi>}</span>
          {percent !== null && (
            <strong className="text-primary tabular-nums">
              {(percent / 100).toLocaleString(language, { style: "percent" })}
            </strong>
          )}
        </div>
      </div>
      <Progress value={percent} aria-label={label} />
      {(hint || onCancel) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {hint && (
            <p className="min-w-0 flex-[1_1_10rem] text-muted-foreground leading-5 text-balance">
              {hint}
            </p>
          )}
          {onCancel && (
            <Button className="ms-auto min-h-10" variant="outline" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
