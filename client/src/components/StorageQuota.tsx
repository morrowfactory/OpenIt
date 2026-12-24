import type { inferRouterOutputs } from "@trpc/server";
import { HardDrive } from "lucide-react";
import type { AppRouter } from "../../../server/routers";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useI18n } from "@/i18n";

type Quota = NonNullable<inferRouterOutputs<AppRouter>["userFiles"]["quota"]>;

export function StorageQuota({ quota }: { quota: Quota }) {
  const { t } = useI18n();
  const mb = 1024 * 1024;
  const metrics = [
    {
      label: t("home.fileCount"),
      used: quota.fileCount,
      limit: quota.maxFiles,
      text: `${quota.fileCount} / ${quota.maxFiles}`,
    },
    {
      label: t("home.usedSpace"),
      used: quota.totalSize,
      limit: quota.maxTotalSize,
      text: `${(quota.totalSize / mb).toFixed(1)} MB / ${quota.maxTotalSize / mb} MB`,
    },
  ];

  return (
    <Card className="@container py-4 sm:py-5">
      <CardContent className="space-y-4 px-4 @2xl:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <HardDrive className="size-4 text-primary" />
            {t("home.storageQuota")}
          </h2>
          <span className="text-xs text-muted-foreground">
            {t("home.singleFileLimit")} <bdi dir="ltr">{quota.maxSingleFile / mb} MB</bdi>
          </span>
        </div>
        <div className="grid gap-x-8 gap-y-4 @2xl:grid-cols-2">
          {metrics.map(({ label, used, limit, text }) => (
            <div key={label} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
                <span className="text-muted-foreground">{label}</span>
                <bdi dir="ltr" className="font-medium tabular-nums">{text}</bdi>
              </div>
              <Progress aria-label={label} value={limit > 0 ? Math.min(100, used / limit * 100) : 0} />
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
