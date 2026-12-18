interface AnimatedNumberProps {
    value: string | number | undefined;
}

// AnimatedNumber 保留原有调用点, 但直接显示最终格式化值, 避免统计更新时每帧触发 React 渲染。
export function AnimatedNumber({ value }: AnimatedNumberProps) {
    if (value === undefined || value === null || value === '-') {
        return <span>-</span>;
    }

    const numericValue = typeof value === 'string'
        ? Number.parseFloat(value.replace(/,/g, ''))
        : value;
    if (!Number.isFinite(numericValue)) return <span>{value}</span>;

    const decimalPlaces = typeof value === 'string' && value.includes('.') ? 2 : 0;
    return (
        <span>
            {numericValue.toLocaleString('en-US', {
                minimumFractionDigits: decimalPlaces,
                maximumFractionDigits: decimalPlaces,
            })}
        </span>
    );
}
