import { ScrollText, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useClearLogs } from '@/api/log';
import { SettingKey, useSettingList, useSetSetting } from '@/api/setting';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';

// SettingLog 管理进程内请求诊断日志的采集开关与历史清理。
export function SettingLog() {
    const t = useTranslations('setting');
    const { data: settings, isLoading } = useSettingList();
    const setSetting = useSetSetting();
    const clearLogs = useClearLogs();
    const logSetting = settings?.find((setting) => setting.key === SettingKey.RequestLogEnabled);
    const storedEnabled = logSetting?.value !== 'false';

    const handleToggle = (enabled: boolean) => {
        setSetting.mutate(
            { key: SettingKey.RequestLogEnabled, value: String(enabled) },
            {
                onSuccess: () => toast.success(t('saved')),
                onError: () => toast.error(t('log.toggleFailed')),
            },
        );
    };

    const handleClearLogs = () => {
        clearLogs.mutate(undefined, {
            onSuccess: () => toast.success(t('log.clearSuccess')),
            onError: () => toast.error(t('log.clearFailed')),
        });
    };

    return (
        <div className="space-y-5 rounded-3xl border border-border bg-card p-4 sm:p-6">
            <h2 className="flex items-center gap-2 text-lg font-bold text-card-foreground">
                <ScrollText className="size-5" />
                {t('log.title')}
            </h2>
            <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t('log.enabled.label')}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('log.enabled.description')}</p>
                </div>
                <Switch
                    checked={storedEnabled}
                    onCheckedChange={handleToggle}
                    disabled={isLoading || !logSetting || setSetting.isPending}
                    aria-label={t('log.enabled.label')}
                    className="mt-0.5"
                />
            </div>
            <div className="flex flex-col gap-3 border-t border-border/70 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                    <Trash2 className="size-5 shrink-0 text-muted-foreground" />
                    <span className="text-sm font-medium">{t('log.clear.label')}</span>
                </div>
                <Button
                    variant="destructive"
                    size="sm"
                    onClick={handleClearLogs}
                    disabled={clearLogs.isPending}
                    className="w-full rounded-xl sm:w-auto"
                >
                    {clearLogs.isPending ? t('log.clear.clearing') : t('log.clear.button')}
                </Button>
            </div>
        </div>
    );
}
