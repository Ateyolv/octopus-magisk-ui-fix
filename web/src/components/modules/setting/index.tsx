import { SettingAppearance } from './Appearance';
import { SettingSystem } from './System';
import { SettingAPIKey } from './APIKey';
import { SettingLLMPrice } from './LLMPrice';
import { SettingAccount } from './Account';
import { SettingInfo } from './Info';
import { SettingLog } from './Log';
import { SettingBackup } from './Backup';

// Setting 渲染设置页面正文。
export function Setting() {
    return (
        <div className="h-full min-h-0 overflow-y-auto overscroll-contain rounded-t-3xl pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-4">
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <SettingInfo />
                <SettingAppearance />
                <SettingAccount />
                <SettingSystem />
                <SettingLog />
                <SettingLLMPrice />
                <SettingAPIKey />
                <SettingBackup />
            </div>
        </div>
    );
}
