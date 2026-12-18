import type { CSSProperties, ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import Logo from '@/components/modules/logo';
import { NAV_ITEMS, useAppStore } from '@/stores/app';
import { preloadPage } from '@/lib/page-preload';
import { cn } from '@/lib/utils';

// AppShell 作为普通用户界面的稳定布局层，统一渲染导航、顶栏和页面内容。
export function AppShell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
    const currentPage = useAppStore((state) => state.currentPage);
    const setCurrentPage = useAppStore((state) => state.setCurrentPage);
    const t = useTranslations('navbar');
    // 价格页没有自己的导航按钮, 高亮就归到设置项。
    const activeIndex = NAV_ITEMS.findIndex((route) => route.id === (currentPage === 'model' ? 'setting' : currentPage));

    return (
        <div className="mx-auto flex h-dvh max-w-6xl animate-in flex-col overflow-hidden px-3 fade-in duration-300 lg:grid lg:grid-cols-[auto_1fr] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-6 lg:px-6">
            <div className="relative z-50 lg:row-span-2 lg:min-h-screen">
                <nav
                    aria-label="Main Navigation"
                    className={cn(
                        'fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-1/2 isolate -translate-x-1/2 flex animate-in items-center gap-1 p-3 fade-in zoom-in-95 duration-300',
                        'lg:sticky lg:top-30 lg:left-auto lg:bottom-auto lg:translate-x-0 lg:flex-col lg:gap-3',
                        'bg-sidebar text-sidebar-foreground border border-sidebar-border rounded-3xl',
                    )}
                >
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-3 top-3 z-10 size-11 rounded-2xl bg-sidebar-primary transition-transform duration-200 ease-out [transform:translateX(var(--nav-offset-x))] lg:size-12 lg:[transform:translateY(var(--nav-offset-y))]"
                        style={{
                            '--nav-offset-x': `${activeIndex * 3}rem`,
                            '--nav-offset-y': `${activeIndex * 3.75}rem`,
                        } as CSSProperties}
                    />
                    {NAV_ITEMS.map((route) => {
                        const isActive = currentPage === route.id || (currentPage === 'model' && route.id === 'setting');

                        return (
                            <button
                                key={route.id}
                                type="button"
                                aria-label={route.label}
                                aria-current={isActive ? 'page' : undefined}
                                onMouseEnter={() => preloadPage(route.id)}
                                onFocus={() => preloadPage(route.id)}
                                onTouchStart={() => preloadPage(route.id)}
                                onClick={() => {
                                    preloadPage(route.id);
                                    setCurrentPage(route.id);
                                }}
                                className={cn(
                                    'relative z-20 flex size-11 items-center justify-center rounded-2xl p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-primary lg:size-12 lg:p-3',
                                    isActive ? 'text-sidebar-primary-foreground' : 'text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground',
                                )}
                            >
                                <span className="relative z-10">
                                    <route.icon strokeWidth={2} />
                                </span>
                            </button>
                        );
                    })}
                </nav>
            </div>

            <header className="my-3 lg:my-6 flex flex-none items-center gap-x-2 px-2">
                <Logo size={48} />
                <div className="min-w-0 flex-1 overflow-hidden">
                    <span className="mt-1 truncate text-3xl font-bold">{t(currentPage)}</span>
                </div>
                {actions && <div className="ml-auto">{actions}</div>}
            </header>

            <main className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
                {children}
            </main>
        </div>
    );
}
