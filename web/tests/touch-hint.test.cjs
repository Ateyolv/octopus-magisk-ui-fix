const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const sourcePath = path.join(__dirname, '../src/lib/touch-hint.ts');
const sourceText = fs.readFileSync(sourcePath, 'utf8');
const js = ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleObject = { exports: {} };
new Function('module', 'exports', js)(moduleObject, moduleObject.exports);
const { createTouchHint } = moduleObject.exports;

function makeGesture() {
    let scheduled;
    let canceled = 0;
    let opened = 0;
    let suppressed = 0;
    let now = 1000;
    let move;
    let end;
    let cancel;
    const gesture = createTouchHint({
        open: () => opened++,
        suppressClick: () => suppressed++,
        schedule: (fn) => { scheduled = fn; return 1; },
        unschedule: () => canceled++,
        now: () => now,
        listen: (onCancel, onMove, onEnd) => {
            cancel = onCancel;
            move = onMove;
            end = onEnd;
            return () => {};
        },
    });
    const pointer = (overrides = {}) => ({ pointerId: 7, pointerType: 'touch', clientX: 20, clientY: 30, isPrimary: true, button: 0, ...overrides });
    const click = (detail = 1) => {
        const result = { prevented: false, stopped: false };
        gesture.clickCapture({ detail, preventDefault: () => { result.prevented = true; }, stopPropagation: () => { result.stopped = true; } });
        return result;
    };
    return { gesture, pointer, click, get scheduled() { return scheduled; }, get canceled() { return canceled; }, get opened() { return opened; }, get suppressed() { return suppressed; }, set now(value) { now = value; }, get move() { return move; }, get end() { return end; }, get cancel() { return cancel; } };
}

test('short touch tap remains a normal business click', () => {
    const state = makeGesture();
    state.gesture.pointerDown(state.pointer());
    state.end(7);
    const result = state.click();
    assert.equal(state.opened, 0);
    assert.equal(result.prevented, false);
    assert.equal(result.stopped, false);
});

test('long press opens a hint and suppresses only its compatibility click', () => {
    const state = makeGesture();
    state.gesture.pointerDown(state.pointer());
    state.scheduled();
    assert.equal(state.opened, 1);
    assert.equal(state.suppressed, 1);
    state.end(7);
    const result = state.click();
    assert.equal(result.prevented, true);
    assert.equal(result.stopped, true);

    // A new tap must not be eaten by a stale click-suppression flag.
    state.gesture.pointerDown(state.pointer({ pointerId: 8 }));
    const nextTap = state.click();
    assert.equal(nextTap.prevented, false);
    assert.equal(nextTap.stopped, false);
});

test('movement, scroll cancellation, pointercancel and secondary pointers never open a hint', () => {
    for (const cancelWith of ['move', 'scroll', 'pointercancel']) {
        const state = makeGesture();
        state.gesture.pointerDown(state.pointer());
        if (cancelWith === 'move') state.move(state.pointer({ clientX: 40 }));
        if (cancelWith === 'scroll') state.cancel();
        if (cancelWith === 'pointercancel') state.end(7);
        state.scheduled();
        assert.equal(state.opened, 0, `${cancelWith} should cancel the pending long press`);
        if (cancelWith === 'move') assert.equal(state.suppressed, 1, 'drag should suppress its compatibility click');
        assert.equal(state.click().prevented, false, `${cancelWith} must not swallow a later click`);
    }
    const multi = makeGesture();
    multi.gesture.pointerDown(multi.pointer({ isPrimary: false }));
    assert.equal(multi.scheduled, undefined);
    const mouse = makeGesture();
    mouse.gesture.pointerDown(mouse.pointer({ pointerType: 'mouse' }));
    assert.equal(mouse.scheduled, undefined);
});

test('keyboard activation is never swallowed by touch suppression', () => {
    const state = makeGesture();
    state.gesture.pointerDown(state.pointer());
    state.scheduled();
    const result = state.click(0);
    assert.equal(result.prevented, false);
    assert.equal(result.stopped, false);
});

test('shared Tooltip preserves desktop/focus behavior and adds touch-only long press', () => {
    const tooltip = fs.readFileSync(path.join(__dirname, '../src/components/ui/tooltip.tsx'), 'utf8');
    assert.match(tooltip, /event\.pointerType === 'touch'/);
    const touchHint = fs.readFileSync(path.join(__dirname, '../src/lib/touch-hint.ts'), 'utf8');
    assert.match(touchHint, /setTimeout\(callback, 550\)/);
    assert.match(tooltip, /window\.addEventListener\('scroll', cancel, true\)/);
    assert.match(tooltip, /onPointerDownCapture/);
    assert.match(tooltip, /onClickCapture/);
    assert.match(tooltip, /Tooltip as TooltipPrimitive/);
    assert.match(tooltip, /data-slot="tooltip-trigger"/);
    assert.match(tooltip, /max-w-\[calc\(100vw-2rem\)\]/);
});

test('activity heatmap days support touch, keyboard and horizontal scrolling', () => {
    const activityPath = path.join(__dirname, '../src/components/modules/home/activity.tsx');
    const activity = fs.readFileSync(activityPath, 'utf8');
    const styles = fs.readFileSync(path.join(__dirname, '../src/globals.css'), 'utf8');
    assert.match(activity, /role="group"[\s\S]*?aria-label=\{t\('title'\)\}/);
    assert.match(activity, /onKeyDown=\{\(event\) => \{[\s\S]*?ArrowLeft[\s\S]*?ArrowRight[\s\S]*?ArrowUp[\s\S]*?ArrowDown/);
    assert.match(activity, /tabIndex=\{index === \(focusedDayIndex \?\? lastAvailableDayIndex\) \? 0 : -1\}/);
    assert.match(activity, /<button[\s\S]*?data-index=\{index\}[\s\S]*?aria-label=\{`\$\{dateLabel\}/);
    assert.match(activity, /onClick=\{\(event\) =>/);
    assert.match(activity, /event\.key === 'Escape'/);
    assert.match(activity, /onPointerCancel=/);
    assert.match(activity, /onScroll=\{\(\) =>/);
    assert.match(styles, /@media \(pointer: coarse\)[\s\S]*?--activity-cell-size: 1\.5rem/);

    const groupCard = fs.readFileSync(path.join(__dirname, '../src/components/modules/group/Card.tsx'), 'utf8');
    assert.match(groupCard, /onKeyDown=\{\(event\) => \{[\s\S]*?event\.key !== 'Enter'[\s\S]*?event\.key !== ' '/);
    assert.match(groupCard, /tabIndex=\{isTouchDevice \? 0 : undefined\}/);
});

test('group member result and status hints use the touch-aware Tooltip', () => {
    for (const filename of ['group/ItemList.tsx', 'group/MemberStatus.tsx']) {
        const component = fs.readFileSync(path.join(__dirname, `../src/components/modules/${filename}`), 'utf8');
        assert.match(component, /TooltipTrigger/);
        assert.match(component, /TooltipContent/);
    }
});

test('four protocol grant cells have accessible help in all supported locales', () => {
    const grantsPath = path.join(__dirname, '../src/components/modules/channel/FormGrants.tsx');
    const grants = fs.readFileSync(grantsPath, 'utf8');
    assert.match(grants, /<HelpPopover label=\{t\('protocolHelpLabel'\)\} text=\{t\('protocolHelp'\)\} \/>/);
    assert.match(grants, /OpenAIChatCompletion[\s\S]*?OpenAIResponse[\s\S]*?AnthropicMessage[\s\S]*?OpenAIImage/);
    for (const [filename, tokens] of [
        ['zh_hans.json', ['Chat Completions', 'Responses', 'Anthropic Messages', 'Image']],
        ['zh_hant.json', ['Chat Completions', 'Responses', 'Anthropic Messages', 'Image']],
        ['en.json', ['Chat Completions', 'Responses', 'Anthropic Messages', 'Image']],
    ]) {
        const locale = JSON.parse(fs.readFileSync(path.join(__dirname, `../src/locales/${filename}`), 'utf8'));
        assert.ok(locale.channel.form.protocolHelpLabel);
        for (const token of tokens) assert.ok(locale.channel.form.protocolHelp.includes(token));
    }
});

test('price management and monetary displays are absent from the web client', () => {
    const root = path.join(__dirname, '../src');
    for (const filename of [
        'components/modules/setting/LLMPrice.tsx',
        'components/modules/model/index.tsx',
        'api/model.ts',
    ]) assert.equal(fs.existsSync(path.join(root, filename)), false, `${filename} should be removed`);

    for (const filename of [
        'components/modules/home/total.tsx',
        'components/modules/home/chart.tsx',
        'components/modules/home/rank.tsx',
        'components/modules/home/activity.tsx',
        'components/modules/channel/Card.tsx',
        'components/modules/channel/Stats.tsx',
        'components/modules/log/Item.tsx',
        'components/modules/setting/APIKey.tsx',
        'components/modules/apikey-dashboard/index.tsx',
    ]) {
        const source = fs.readFileSync(path.join(root, filename), 'utf8');
        assert.doesNotMatch(source, /total_cost|input_cost|output_cost|totalCost|inputCost|outputCost|max_cost|maxCost|DollarSign|formatMoney/,
            `${filename} must not render money or price limits`);
    }
});

test('IconButton uses tip as fallback accessible name without overriding explicit names', () => {
    const iconButton = fs.readFileSync(path.join(__dirname, '../src/components/common/IconButton.tsx'), 'utf8');
    assert.match(iconButton, /aria-label=\{props\['aria-label'\] \?\? \(tip \|\| undefined\)\}/);
    assert.match(iconButton, /props\.disabled \? \([\s\S]*?role="button" aria-disabled="true"[\s\S]*?tabIndex=\{0\}/);
    assert.match(iconButton, /aria-hidden=\{tip && props\.disabled \? true : undefined\}/);
});
