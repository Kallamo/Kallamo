// The roleplay narrator plans each character's turn inside <scene_plan> before narrating. The plan
// is diagnostics only: it never reaches the reply, the history or the stream.
const OPEN_TAG = '<scene_plan>';
const CLOSE_TAG = '</scene_plan>';
const PLAN_BLOCK = /<scene_plan>([\s\S]*?)<\/scene_plan>/i;
const PLAN_BLOCKS = /<scene_plan>[\s\S]*?<\/scene_plan>\s*/gi;
const UNCLOSED_PLAN = /<scene_plan>([\s\S]*)$/i;
const LEADING_REASONING = /^\s*<think>[\s\S]*?<\/think>/i;

// A model that forgets the tag still writes the plan in its format, one line per character:
// "Name | knows: ... | notices: ... | wants: ... | does: ...". The labels may come translated.
const PLAN_LABELS = new Set(['knows', 'notices', 'wants', 'does']);
const LIST_MARKER = /^(?:[-*•]|\d+[.)])\s+/;
const LABELED = /^([\p{L}][\p{L}\s'-]{0,24}):\s*\S/u;
// A plan line names its character before the first bar, so a line still without one this far in,
// or with prose punctuation before it, is narration.
const NAME_REACH = 60;
const PROSE_MARK = /[,!?"“”«»—…]/;

function isPlanLine(line) {
    const parts = String(line).trim().replace(LIST_MARKER, '').split('|').map(part => part.trim());
    if (parts.length < 3) return false;
    const name = parts[0].replace(/^\*+|\*+$/g, '').trim();
    if (!name || name.length > NAME_REACH || name.includes(':')) return false;
    const labels = parts.slice(1).map(part => LABELED.exec(part.replace(/\*/g, ''))?.[1].trim().toLowerCase());
    const known = labels.filter(label => PLAN_LABELS.has(label)).length;
    // The model sometimes skips a field, so two of ours, or a full row of translated ones, will do.
    return known >= 2 || (labels.length >= 3 && labels.every(Boolean));
}

function withoutPlanLines(reply) {
    const lines = String(reply).split('\n');
    const plan = lines.filter(isPlanLine).map(line => line.trim());
    if (!plan.length) return { plan, text: reply };
    return { plan, text: lines.filter(line => !isPlanLine(line)).join('\n').replace(/\n{3,}/g, '\n\n') };
}

// Reasoning stays as the model wrote it; a plan drafted inside it is not the one that counts.
function extractScenePlan(text) {
    const value = String(text ?? '');
    const reasoning = LEADING_REASONING.exec(value)?.[0] || '';
    const reply = value.slice(reasoning.length);
    const closed = PLAN_BLOCK.exec(reply);
    // A plan the model never closed swallowed the reply; what remains is still not narration.
    const open = closed ? null : UNCLOSED_PLAN.exec(reply);
    const tagged = closed ? closed[1].trim() : open ? open[1].trim() : '';
    const narration = closed ? reply.replace(PLAN_BLOCKS, '') : open ? reply.slice(0, open.index) : reply;
    const loose = withoutPlanLines(narration);
    if (!closed && !open && !loose.plan.length) return { plan: PLAN_BLOCK.exec(reasoning)?.[1].trim() || '', text: value };
    return { plan: [tagged, ...loose.plan].filter(Boolean).join('\n'), text: (reasoning + loose.text).trim() };
}

/**
 * Holds content back only while it could still be the opening of a plan, so a reply without one
 * streams untouched. A plan is dropped up to its closing tag.
 */
function createTaggedPlanFilter() {
    let state = 'detect';
    let buffer = '';
    return {
        push(delta) {
            if (!delta) return '';
            if (state === 'pass') return delta;
            if (state === 'trim') {
                const narration = delta.replace(/^\s+/, '');
                if (narration) state = 'pass';
                return narration;
            }
            buffer += delta;
            if (state === 'detect') {
                const leading = buffer.trimStart();
                if (leading.length < OPEN_TAG.length && OPEN_TAG.startsWith(leading.toLowerCase())) return '';
                if (!leading.toLowerCase().startsWith(OPEN_TAG)) {
                    state = 'pass';
                    const released = buffer;
                    buffer = '';
                    return released;
                }
                state = 'plan';
            }
            const end = buffer.toLowerCase().indexOf(CLOSE_TAG);
            if (end < 0) return '';
            const released = buffer.slice(end + CLOSE_TAG.length).replace(/^\s+/, '');
            state = released ? 'pass' : 'trim';
            buffer = '';
            return released;
        },
        // Whatever is still held when the stream ends was only ever a possible plan opening.
        flush() {
            const released = state === 'detect' ? buffer : '';
            buffer = '';
            state = 'pass';
            return released;
        }
    };
}

// Each line is held only until it can no longer be a plan line; one that is goes nowhere.
function createPlanLineFilter() {
    let line = '';
    let holding = true;
    return {
        push(text) {
            let released = '';
            let rest = text;
            while (rest) {
                const end = rest.indexOf('\n');
                const piece = end < 0 ? rest : rest.slice(0, end + 1);
                rest = end < 0 ? '' : rest.slice(end + 1);
                if (!holding) {
                    released += piece;
                    if (piece.endsWith('\n')) holding = true;
                    continue;
                }
                line += piece;
                if (line.endsWith('\n')) {
                    if (!isPlanLine(line)) released += line;
                    line = '';
                    continue;
                }
                const lead = line.trimStart().replace(LIST_MARKER, '');
                const bar = lead.indexOf('|');
                const head = bar < 0 ? lead : lead.slice(0, bar);
                if (head.length > NAME_REACH || PROSE_MARK.test(head)) {
                    released += line;
                    line = '';
                    holding = false;
                }
            }
            return released;
        },
        flush() {
            const released = line && !isPlanLine(line) ? line : '';
            line = '';
            holding = true;
            return released;
        }
    };
}

function createScenePlanStreamFilter() {
    const tagged = createTaggedPlanFilter();
    const lines = createPlanLineFilter();
    return {
        push(delta) { return lines.push(tagged.push(delta)); },
        flush() { return lines.push(tagged.flush()) + lines.flush(); }
    };
}

module.exports = { createScenePlanStreamFilter, extractScenePlan, isPlanLine };
