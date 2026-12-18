// Keep touch-hint gesture logic independent of React/Radix so cancellation and
// click suppression can be tested without a browser or fake DOM.
export type HintPointer = {
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    isPrimary?: boolean;
    button?: number;
};

type HintClick = { detail: number; preventDefault(): void; stopPropagation(): void };

export function createTouchHint({
    open,
    listen = () => () => {},
    schedule = (callback: () => void) => setTimeout(callback, 550),
    unschedule = (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    now = Date.now,
    suppressClick = () => {},
}: {
    open: () => void;
    listen?: (cancel: () => void, move: (event: HintPointer) => void, end: (pointerId?: number) => void) => () => void;
    schedule?: (callback: () => void) => ReturnType<typeof setTimeout>;
    unschedule?: (timer: ReturnType<typeof setTimeout>) => void;
    now?: () => number;
    suppressClick?: () => void;
}) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let origin: HintPointer | undefined;
    let removeListeners = () => {};
    let suppressUntil = 0;
    let longPress = false;

    const clearTimer = () => {
        if (timer !== undefined) unschedule(timer);
        timer = undefined;
    };
    const cancel = () => {
        clearTimer();
        origin = undefined;
        removeListeners();
        removeListeners = () => {};
    };
    const end = (pointerId?: number) => {
        if (origin && pointerId !== undefined && pointerId !== origin.pointerId) return;
        // Touch browsers may emit a compatibility click after pointerup/contextmenu.
        if (longPress) suppressUntil = now() + 1000;
        cancel();
    };
    const move = (event: HintPointer) => {
        if (origin && event.pointerId === origin.pointerId && Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY) > 10) {
            suppressClick();
            end(event.pointerId);
        }
    };
    const show = () => {
        clearTimer();
        if (!origin) return;
        longPress = true;
        suppressUntil = now() + 1000;
        suppressClick();
        open();
    };

    return {
        pointerDown(event: HintPointer) {
            if (event.pointerType !== 'touch' || event.isPrimary === false) return;
            cancel();
            longPress = false;
            suppressUntil = 0;
            if (event.button !== undefined && event.button !== 0) return;
            origin = event;
            removeListeners = listen(cancel, move, end);
            timer = schedule(show);
        },
        contextMenu(event: { preventDefault(): void; stopPropagation(): void }) {
            if (!origin) return;
            event.preventDefault();
            event.stopPropagation();
            if (!longPress) show();
        },
        clickCapture(event: HintClick) {
            // detail=0 denotes keyboard/assistive activation, never swallow it.
            if (event.detail === 0 || !longPress || now() > suppressUntil) return;
            event.preventDefault();
            event.stopPropagation();
            suppressUntil = 0;
            cancel();
        },
        isLongPress: () => longPress,
        cancel,
        end,
        move,
        dispose() {
            cancel();
            longPress = false;
            suppressUntil = 0;
        },
    };
}
