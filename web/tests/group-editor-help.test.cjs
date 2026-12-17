const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const editorPath = path.join(__dirname, '../src/components/modules/group/Editor.tsx');
const editorText = fs.readFileSync(editorPath, 'utf8');
const source = ts.createSourceFile(editorPath, editorText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function visit(node, predicate) {
    const matches = [];
    const walk = (current) => {
        if (predicate(current)) matches.push(current);
        current.forEachChild(walk);
    };
    walk(node);
    return matches;
}

function jsxTag(node) {
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return null;
    const tag = ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
    return ts.isIdentifier(tag) ? tag.text : null;
}

function jsxElements(node, tag) {
    return visit(node, (candidate) => jsxTag(candidate) === tag);
}

function jsxAttributes(node) {
    const attributes = ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
    return new Map(attributes.properties
        .filter(ts.isJsxAttribute)
        .map((attribute) => [attribute.name.getText(source), attribute]));
}

function attributeString(attributes, name) {
    const initializer = attributes.get(name)?.initializer;
    return initializer && ts.isStringLiteral(initializer) ? initializer.text : null;
}

function attributeCallStringArgument(attributes, name) {
    const initializer = attributes.get(name)?.initializer;
    if (!initializer || !ts.isJsxExpression(initializer) || !initializer.expression || !ts.isCallExpression(initializer.expression)) return null;
    const firstArgument = initializer.expression.arguments[0];
    return firstArgument && ts.isStringLiteral(firstArgument) ? firstArgument.text : null;
}

function topLevelFunction(name) {
    return source.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
}

test('FieldHelp uses a touch-operable button and displays its hint in a Popover', () => {
    const component = topLevelFunction('FieldHelp');
    assert.ok(component, 'FieldHelp component should be defined');

    const trigger = jsxElements(component, 'PopoverTrigger').find((node) => jsxAttributes(node).has('asChild'));
    assert.ok(trigger, 'PopoverTrigger should pass the native button through with asChild');
    const button = jsxElements(trigger, 'button')[0];
    assert.ok(button, 'Popover trigger should be a native button');
    const attributes = jsxAttributes(button);
    assert.equal(attributeString(attributes, 'type'), 'button');
    assert.equal((attributes.get('aria-label')?.initializer?.expression)?.getText(source), 'label');
    assert.match(attributeString(attributes, 'className') || '', /size-8/, 'touch target should be 32×32');
    assert.equal(attributeString(jsxAttributes(jsxElements(button, 'HelpCircle')[0]), 'aria-hidden'), 'true');
    assert.ok(jsxElements(component, 'PopoverContent').length, 'hint text should render in PopoverContent');
    assert.match(component.getText(source), /\{text\}/);
});

test('group editor dialog does not dismiss on outside clicks while help popover is open', () => {
    const groupCard = fs.readFileSync(path.join(__dirname, '../src/components/modules/group/Card.tsx'), 'utf8');
    assert.match(groupCard, /dismissOnClickOutside=\{false\}/, 'group editor should remain open during popover interaction');

    const dialog = fs.readFileSync(path.join(__dirname, '../src/components/ui/morphing-dialog.tsx'), 'utf8');
    assert.match(dialog, /target\?\.closest\('\[data-slot="popover-content"\]'\)/, 'outside-click handler should ignore the popover portal');
});

test('help controls are outside field labels and every group hint remains accessible', () => {
    const heading = topLevelFunction('FieldHeading');
    assert.ok(heading, 'FieldHeading should be defined');
    const row = jsxElements(heading, 'div').find((candidate) => {
        const tags = candidate.children.filter((child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)).map(jsxTag);
        return tags.includes('FieldLabel') && tags.includes('FieldHelp');
    });
    assert.ok(row, 'FieldLabel and help button should be siblings');
    assert.equal(jsxElements(row.children.find((child) => jsxTag(child) === 'FieldLabel'), 'FieldHelp').length, 0);

    const expectedHints = [
        'form.modeHint',
        'form.retryCountHint',
        'form.retryIntervalHint',
        'form.nonStreamTimeoutHint',
        'form.streamTimeoutHint',
        'form.streamTotalTimeoutHint',
        'form.cooldownHint',
        'form.affinityHint',
    ];
    const headings = jsxElements(source, 'FieldHeading');
    assert.equal(headings.length, expectedHints.length);
    const actualHints = headings.map((node) => {
        const props = jsxAttributes(node);
        const help = props.get('help')?.initializer?.expression;
        assert.ok(help && ts.isCallExpression(help));
        assert.ok(attributeString(props, 'htmlFor'), 'the control association must be retained');
        return help.arguments[0].text;
    });
    assert.deepEqual(actualHints, expectedHints);

    const reasoningHelp = jsxElements(source, 'FieldHelp').find((node) =>
        attributeCallStringArgument(jsxAttributes(node), 'text') === 'form.reasoningFilterHint');
    assert.ok(reasoningHelp, 'reasoning filter should retain its help button');
    assert.equal(jsxTag(reasoningHelp.parent), 'div', 'reasoning help button should be outside the toggle label');
    const reasoningSiblings = reasoningHelp.parent.children.filter((child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)).map(jsxTag);
    assert.ok(reasoningSiblings.includes('label'));
    assert.ok(reasoningSiblings.includes('FieldHelp'));

    for (const [filename, expectedLabel] of [
        ['zh_hans.json', '查看帮助'],
        ['en.json', 'View help'],
        ['zh_hant.json', '查看幫助'],
    ]) {
        const locale = JSON.parse(fs.readFileSync(path.join(__dirname, `../src/locales/${filename}`), 'utf8'));
        assert.equal(locale.group.form.helpLabel, expectedLabel);
    }
});
