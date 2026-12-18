import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LucideIcon } from 'lucide-react';
import { Home, Radio, FolderTree, Settings, Logs, Activity } from 'lucide-react';

// Page 表示应用支持的固定页面集合。
export type Page = 'home' | 'channel' | 'group' | 'probe' | 'log' | 'setting';

// NavItem 描述导航按钮使用的页面标识、文案和图标。
type NavItem = { id: Page; label: string; icon: LucideIcon };

// NAV_ITEMS 是窄屏底部导航与平板侧边导航共用的固定定义。
export const NAV_ITEMS: NavItem[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'channel', label: 'Channel', icon: Radio },
    { id: 'group', label: 'Group', icon: FolderTree },
    { id: 'probe', label: 'ModelMonitor', icon: Activity },
    { id: 'log', label: 'Log', icon: Logs },
    { id: 'setting', label: 'Setting', icon: Settings },
];

interface AppState {
    currentPage: Page; // 当前选中的固定页面。
    setCurrentPage: (page: Page) => void; // 切换当前页面。
}

// useAppStore 保存应用当前页面。
export const useAppStore = create<AppState>()(
    persist(
        (set) => ({
            currentPage: 'home',
            setCurrentPage: (page) => set({ currentPage: page }),
        }),
        {
            name: 'nav-storage',
            merge: (persistedState, currentState) => {
                const persisted = persistedState as Partial<AppState>;
                return {
                    ...currentState,
                    currentPage: (persisted.currentPage as string) === 'model' ? 'setting' : (persisted.currentPage ?? currentState.currentPage),
                };
            },
        }
    )
);
