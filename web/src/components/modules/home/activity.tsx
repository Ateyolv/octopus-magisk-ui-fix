import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import dayjs from 'dayjs';
import { useStatsDaily, type StatsDailyFormatted } from '@/api/stats';

// 热力图上的一天。
interface ActivityDay {
    dateStr: string; // YYYYMMDD, 同时用作格子的 key 和提示的日期来源。
    formatted: StatsDailyFormatted | null; // 当日统计, 无数据为 null。
}

type ActivityTooltip = ActivityDay & {
    x: number;
    y: number;
    visible: boolean;
    source: 'hover' | 'pinned';
};

// Activity 以一年的日历热力图展示每日请求量, 悬浮某天时显示当日统计。
export function Activity() {
    const { data: stats, maxRequestCount } = useStatsDaily();
    const t = useTranslations('home.activity');
    const scrollRef = useRef<HTMLDivElement>(null); // 横向滚动容器, 用于贴右和判断两端。
    const tooltipElementRef = useRef<HTMLDivElement>(null);
    // 悬浮提示内容与位置; 关闭时先转为不可见再移除, 以走完淡出过渡。
    const [tooltip, setTooltip] = useState<ActivityTooltip | null>(null);
    const tooltipRef = useRef<ActivityTooltip | null>(null);
    const lastPointerTypeRef = useRef<string | null>(null);
    const pointerStartRef = useRef<{ id: number; x: number; y: number; dragged: boolean } | null>(null);
    const draggedPointerRef = useRef(false);
    const [edges, setEdges] = useState({ atStart: true, atEnd: true }); // 横向滚动是否已抵达两端。
    const [focusedDayIndex, setFocusedDayIndex] = useState<number | null>(null);

    const updateTooltip = useCallback((next: ActivityTooltip | null) => {
        tooltipRef.current = next;
        setTooltip(next);
    }, []);

    const closeTooltip = useCallback(() => {
        const current = tooltipRef.current;
        if (current?.visible) updateTooltip({ ...current, visible: false });
    }, [updateTooltip]);

    // 自本周向前推 53 周的周日起逐日铺满 54 列; 今天之后的日期为 null, 只占位不渲染格子。
    // 378 次 dayjs 运算加建表, 只应随统计数据变化重算。
    const days = useMemo<(ActivityDay | null)[]>(() => {
        if (!stats) return [];
        const byDate = new Map(stats.map((stat) => [stat.date, stat]));
        const today = dayjs();
        const start = today.subtract(today.day() + 53 * 7, 'day');

        return Array.from({ length: 54 * 7 }, (_, index) => {
            const date = start.add(index, 'day');
            if (date.isAfter(today, 'day')) return null;
            const dateStr = date.format('YYYYMMDD');
            return { dateStr, formatted: byDate.get(dateStr) ?? null };
        });
    }, [stats]);
    const lastAvailableDayIndex = days.reduce((lastIndex, day, index) => day ? index : lastIndex, -1);

    // 记录横向滚动是否已抵达两端, 供遮罩判断淡化哪一侧。
    const checkScroll = () => {
        const node = scrollRef.current;
        if (!node) return;
        setEdges({
            atStart: node.scrollLeft <= 1,
            atEnd: Math.abs(node.scrollWidth - node.clientWidth - node.scrollLeft) <= 1,
        });
    };

    // 点击热图外部、按 Escape 或页面滚动时关闭固定提示。
    useEffect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target;
            const dayCell = target instanceof Element ? target.closest('button[data-index]') : null;
            if (dayCell && scrollRef.current?.contains(dayCell)) return;
            closeTooltip();
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && tooltipRef.current?.visible) {
                event.preventDefault();
                event.stopPropagation();
                closeTooltip();
            }
        };
        const handleScroll = () => closeTooltip();

        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown, true);
        document.addEventListener('scroll', handleScroll, true);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown, true);
            document.removeEventListener('scroll', handleScroll, true);
        };
    }, [closeTooltip]);

    // 默认停在最右侧, 露出最近的日期; 窗口尺寸变化后重新贴右并关闭提示。
    // 赋值 scrollLeft 会触发 scroll 事件, 边缘状态由 onScroll 更新, 此处无需重复计算。
    useLayoutEffect(() => {
        const scrollToRight = () => {
            if (!scrollRef.current) return;
            scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
        };
        const handleResize = () => {
            scrollToRight();
            closeTooltip();
        };
        scrollToRight();
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [days, closeTooltip]);

    // 把提示限制在视口内; 先测量实际尺寸再夹紧坐标, 避免手机窄屏贴边溢出。
    useLayoutEffect(() => {
        const node = tooltipElementRef.current;
        if (!node || !tooltip?.visible) return;

        const margin = 8;
        const rect = node.getBoundingClientRect();
        const left = Math.max(margin, Math.min(tooltip.x - rect.width / 2, window.innerWidth - rect.width - margin));
        const above = tooltip.y - rect.height - margin;
        const top = above >= margin
            ? above
            : Math.max(margin, Math.min(tooltip.y + 14 + margin, window.innerHeight - rect.height - margin));
        node.style.left = `${left}px`;
        node.style.top = `${top}px`;
    }, [tooltip?.dateStr, tooltip?.formatted, tooltip?.visible, tooltip?.x, tooltip?.y]);

    // 网格与悬浮状态无关: 悬浮会重渲染本组件, 但不应重建这 378 个节点。
    // 格子也不各自挂监听, 由网格统一委托, data-index 即回查 days 的下标。
    const grid = useMemo(() => (
        <div
            className="activity-heatmap grid gap-1"
            role="group"
            aria-label={t('title')}
            onKeyDown={(event) => {
                const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-index]');
                const currentIndex = target?.dataset.index === undefined ? null : Number(target.dataset.index);
                if (currentIndex === null) return;
                const delta = event.key === 'ArrowLeft' ? -7
                    : event.key === 'ArrowRight' ? 7
                        : event.key === 'ArrowUp' ? -1
                            : event.key === 'ArrowDown' ? 1
                                : 0;
                if (delta === 0) return;
                const nextIndex = currentIndex + delta;
                if (nextIndex < 0 || nextIndex >= days.length || !days[nextIndex]) return;
                event.preventDefault();
                setFocusedDayIndex(nextIndex);
                event.currentTarget.querySelector<HTMLButtonElement>(`button[data-index="${nextIndex}"]`)?.focus();
            }}
            onPointerOver={(event) => {
                if (event.pointerType === 'touch') return;
                const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-index]');
                const index = target?.dataset.index;
                const day = index === undefined ? null : days[Number(index)];
                if (!day || !target) return;
                const rect = target.getBoundingClientRect();
                updateTooltip({ ...day, x: rect.left + rect.width / 2, y: rect.top, visible: true, source: 'hover' });
            }}
            onPointerDown={(event) => {
                lastPointerTypeRef.current = event.pointerType;
                draggedPointerRef.current = false;
                pointerStartRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
            }}
            onPointerMove={(event) => {
                const start = pointerStartRef.current;
                if (!start || start.id !== event.pointerId || start.dragged) return;
                const deltaX = event.clientX - start.x;
                const deltaY = event.clientY - start.y;
                if (Math.hypot(deltaX, deltaY) > 8) start.dragged = true;
            }}
            onPointerUp={(event) => {
                const start = pointerStartRef.current;
                if (!start || start.id !== event.pointerId) return;
                pointerStartRef.current = null;
                draggedPointerRef.current = start.dragged;
                if (start.dragged) window.setTimeout(() => { draggedPointerRef.current = false; }, 0);
            }}
            onPointerCancel={() => {
                pointerStartRef.current = null;
                draggedPointerRef.current = false;
            }}
            onClick={(event) => {
                const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-index]');
                if (!target || draggedPointerRef.current) {
                    draggedPointerRef.current = false;
                    return;
                }
                // 鼠标点击不改变桌面悬停行为; 键盘原生 click 和触屏/笔点击则切换固定提示。
                if (event.detail !== 0 && lastPointerTypeRef.current === 'mouse') return;
                const index = target.dataset.index;
                const day = index === undefined ? null : days[Number(index)];
                if (!day) return;
                const current = tooltipRef.current;
                if (current?.visible && current.source === 'pinned' && current.dateStr === day.dateStr) {
                    closeTooltip();
                    return;
                }
                const rect = target.getBoundingClientRect();
                updateTooltip({ ...day, x: rect.left + rect.width / 2, y: rect.top, visible: true, source: 'pinned' });
            }}
        >
            {days.map((day, index) => {
                if (!day) return <div key={`future-${index}`} />;

                const level = maxRequestCount > 0
                    ? Math.min(4, Math.ceil((day.formatted?.request_count.raw ?? 0) * 4 / maxRequestCount))
                    : 0;
                const dateLabel = `${day.dateStr.slice(0, 4)}-${day.dateStr.slice(4, 6)}-${day.dateStr.slice(6, 8)}`;
                const statsLabel = day.formatted
                    ? ([
                        ['requestCount', day.formatted.request_count],
                        ['waitTime', day.formatted.wait_time],
                        ['totalToken', day.formatted.total_token],
                        ['totalCost', day.formatted.total_cost],
                    ] as const).map(([labelKey, metric]) => `${t(labelKey)}: ${metric.formatted.value}${metric.formatted.unit}`).join(', ')
                    : t('noData');

                return (
                    <button
                        key={day.dateStr}
                        type="button"
                        data-index={index}
                        tabIndex={index === (focusedDayIndex ?? lastAvailableDayIndex) ? 0 : -1}
                        onFocus={() => setFocusedDayIndex(index)}
                        aria-label={`${dateLabel}. ${statsLabel}`}
                        className="block h-full w-full appearance-none cursor-pointer rounded-sm border-0 p-0 transition-transform hover:scale-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1"
                        style={{
                            backgroundColor: level === 0 ? 'var(--muted)' : 'var(--primary)',
                            opacity: level === 0 ? 1 : level / 4,
                        }}
                    />
                );
            })}
        </div>
    ), [days, focusedDayIndex, lastAvailableDayIndex, maxRequestCount, t, updateTooltip, closeTooltip]);

    // 遮罩只淡化仍可继续滚动的那一侧, 两端都到头则不淡化。
    const maskImage = edges.atStart && edges.atEnd
        ? 'none'
        : `linear-gradient(to right, ${[
            edges.atStart ? 'black 0' : 'transparent, rgba(0,0,0,0) 10px, black 40px',
            edges.atEnd ? 'black 100%' : 'black calc(100% - 40px), rgba(0,0,0,0) calc(100% - 10px), transparent',
        ].join(', ')})`;

    return (
        <div className="rounded-3xl bg-card border-border border text-card-foreground">
            <div
                ref={scrollRef}
                onScroll={() => {
                    checkScroll();
                    closeTooltip();
                }}
                onMouseLeave={() => {
                    if (tooltipRef.current?.source === 'hover') closeTooltip();
                }}
                className="overflow-x-auto p-4"
                style={{ maskImage, WebkitMaskImage: maskImage }}
            >
                <div className="ml-auto w-fit">{grid}</div>
            </div>

            {tooltip && createPortal(
                <div
                    ref={tooltipElementRef}
                    id={`activity-day-tooltip-${tooltip.dateStr}`}
                    role="tooltip"
                    onTransitionEnd={(event) => {
                        if (event.target === event.currentTarget && event.propertyName === 'opacity' && !tooltipRef.current?.visible) {
                            updateTooltip(null);
                        }
                    }}
                    className={`fixed z-50 w-fit max-w-[calc(100vw-1rem)] max-h-[calc(100vh-1rem)] overflow-y-auto text-sm bg-background text-foreground border rounded-3xl p-3 transition-opacity duration-200 pointer-events-none ${tooltip.visible ? 'opacity-100' : 'opacity-0'}`}
                    style={{
                        left: 0,
                        top: 0,
                        maxWidth: 'calc(100vw - 16px)',
                        maxHeight: 'calc(100vh - 16px)',
                    }}
                >
                    <div className="space-y-2">
                        <p className="font-semibold text-foreground">
                            {`${tooltip.dateStr.slice(0, 4)}-${tooltip.dateStr.slice(4, 6)}-${tooltip.dateStr.slice(6, 8)}`}
                        </p>
                        {tooltip.formatted ? (
                            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 items-center text-muted-foreground">
                                {([
                                    ['requestCount', tooltip.formatted.request_count],
                                    ['waitTime', tooltip.formatted.wait_time],
                                    ['totalToken', tooltip.formatted.total_token],
                                    ['totalCost', tooltip.formatted.total_cost],
                                ] as const).map(([labelKey, metric]) => (
                                    <Fragment key={labelKey}>
                                        <span className="wrap-break-word">{t(labelKey)}</span>
                                        <span className="min-w-0 break-words text-foreground font-medium text-right">
                                            {metric.formatted.value}{metric.formatted.unit}
                                        </span>
                                    </Fragment>
                                ))}
                            </div>
                        ) : (
                            <p className="text-muted-foreground">{t('noData')}</p>
                        )}
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}
