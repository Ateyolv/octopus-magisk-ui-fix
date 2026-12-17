import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

// 首页各区块可选的非金额统计维度: 次数, 词元。
export type MetricKey = 'count' | 'tokens';

// RankSort 是排行榜当前的排序维度与方向; desc 为真表示由大到小。
// 两个排行榜各自持有一份: 点表头切换维度, 再点同一列翻转方向。
export type RankSort = { key: MetricKey; desc: boolean };

// 首页统计可选的时间周期: 数字为天数, all 为全时段。
// 该周期同时作用于趋势图, 顶部汇总卡片与下方的渠道, 模型榜单, 三处读同一个值。
export type ChartPeriod = '1' | '7' | '30' | 'all';

// PERIOD_DAYS 把周期换算为请求统计接口时的天数窗口, all 取 0 表示不限窗口。
export const PERIOD_DAYS: Record<ChartPeriod, number> = { '1': 1, '7': 7, '30': 30, all: 0 };

// PERIOD_SEQUENCE 是点击切换时的循环顺序。
export const PERIOD_SEQUENCE: ChartPeriod[] = ['1', '7', '30', 'all'];

// periodSinceDate 返回该周期的起始日期, 格式 20060102; all 返回空串表示不设下界。
// 按日期过滤而不是取最后 N 行: 每日统计只为有请求的那天留行, 零流量的日期没有行,
// 取行数会让 7 天跨到更早的日历日, 与榜单按日期范围聚合的后端口径不一致。
export function periodSinceDate(period: ChartPeriod): string {
    if (period === 'all') return '';
    const since = new Date();
    since.setDate(since.getDate() - (Number(period) - 1));
    const month = String(since.getMonth() + 1).padStart(2, '0');
    const day = String(since.getDate()).padStart(2, '0');
    return `${since.getFullYear()}${month}${day}`;
}

// 首页各区块的视图选项, 除渠道名模糊开关外均持久化到 localStorage。
interface HomeViewState {
    channelRankSort: RankSort; // 渠道排行榜的排序维度与方向。
    groupRankSort: RankSort; // 分组排行榜的排序维度与方向。
    chartMetricType: MetricKey; // 趋势图展示的指标。
    chartPeriod: ChartPeriod; // 趋势图的时间周期。
    isChannelNameHidden: boolean; // 是否模糊渠道名称, 分享图跟随此状态, 不持久化。
    setChannelRankSort: (value: RankSort) => void;
    setGroupRankSort: (value: RankSort) => void;
    setChartMetricType: (value: MetricKey) => void;
    setChartPeriod: (value: ChartPeriod) => void;
    setChannelNameHidden: (value: boolean) => void;
}

type PersistedHomeViewState = Partial<Pick<
    HomeViewState,
    'channelRankSort' | 'groupRankSort' | 'chartMetricType' | 'chartPeriod'
>>;

// V1 removed monetary home metrics. Move an old cost selection to request count,
// retaining a valid sort direction and period instead of hydrating an invalid key.
function migrateHomeViewState(persistedState: unknown): PersistedHomeViewState {
    const state = (typeof persistedState === 'object' && persistedState !== null)
        ? persistedState as Record<string, unknown>
        : {};
    const migrateSort = (value: unknown): RankSort => {
        const sort = (typeof value === 'object' && value !== null) ? value as Record<string, unknown> : {};
        return {
            key: sort.key === 'tokens' ? 'tokens' : 'count',
            desc: typeof sort.desc === 'boolean' ? sort.desc : true,
        };
    };
    const period = state.chartPeriod;

    return {
        channelRankSort: migrateSort(state.channelRankSort),
        groupRankSort: migrateSort(state.groupRankSort),
        chartMetricType: state.chartMetricType === 'tokens' ? 'tokens' : 'count',
        chartPeriod: period === '7' || period === '30' || period === 'all' ? period : '1',
    };
}

export const useHomeViewStore = create<HomeViewState>()(
    persist(
        (set) => ({
            channelRankSort: { key: 'count', desc: true },
            groupRankSort: { key: 'count', desc: true },
            chartMetricType: 'count',
            chartPeriod: '1',
            isChannelNameHidden: false,
            setChannelRankSort: (value) => set({ channelRankSort: value }),
            setGroupRankSort: (value) => set({ groupRankSort: value }),
            setChartMetricType: (value) => set({ chartMetricType: value }),
            setChartPeriod: (value) => set({ chartPeriod: value }),
            setChannelNameHidden: (value) => set({ isChannelNameHidden: value }),
        }),
        {
            name: 'home-view-options-storage',
            storage: createJSONStorage(() => localStorage),
            version: 1,
            migrate: migrateHomeViewState,
            partialize: (state) => ({
                channelRankSort: state.channelRankSort,
                groupRankSort: state.groupRankSort,
                chartMetricType: state.chartMetricType,
                chartPeriod: state.chartPeriod,
            }),
        }
    )
);
