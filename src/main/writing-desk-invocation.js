const crypto = require('crypto');
const db = require('./database');
const { selectActiveMessages, parseMemoryBlocks } = require('./features/chat/archive-coverage');
const { readHistorySettings, threadSummaryBlocks, readThreadMessages, threadOfBlock } = require('./features/chat/threads');
const { loadThreadHistory, renderHistorySlice } = require('./features/chat/history-slice');
const { sendApiRequest, getReservedOutputTokens, resolvePayloadLimit } = require('./features/llm/llm.service');
const {
    PAYLOAD_BUDGET_CONTRACT,
    assertPayloadWithinLimit,
    getAvailableHistoryTokens,
    normalizeMaxApiPayload
} = require('./features/llm/payload-budget');
const { packContextItems, renderContextSections, selectRecentWithinBudget } = require('./features/llm/context-budget');
const { stripReasoning } = require('./features/chat/message-text');
const {
    countTokens,
    chunkText,
    generateEmbeddingVector,
    generateEmbeddingVectors,
    executeHybridSearch,
    executeMultiOwnerSearch,
    fuseAndRank
} = require('./rag-service');

// Analysis has no fence. The span is sent as Markdown, or HTML for tables; the model answers in kind.
const MD_RULES =
    `The marked span is Markdown. Return Markdown: # / ## / ### for H1/H2/H3, **bold**, *italic*, ` +
    `- for bullet lists, 1. for ordered lists, > for blockquotes. Do NOT use HTML tags. ` +
    `Preserve the formatting of the original where it still applies.`;
const HTML_RULES =
    `The marked span is HTML (it contains a table). Return valid HTML using the same tags ` +
    `(<table>, <tr>, <td>, <th>, <p>, <strong>, <em>, <ul>, <ol>, <li>, <blockquote>). ` +
    `Do NOT use Markdown. Preserve the table structure.`;

const CHANNEL_INSTRUCTIONS = {
    replacement: (open, close, rules) =>
        `You are editing a single span of the manuscript, marked with ${open} ... ${close} in the text below. ` +
        `Rewrite ONLY the marked span according to the instruction. Use the surrounding text for context but never alter it. ${rules} ` +
        `Return ONLY the new version of the marked span, wrapped exactly once in ${open} and ${close}, with nothing before or after.`,
    insertion: (open, close, rules) =>
        `You are expanding the manuscript at the span marked with ${open} ... ${close} in the text below. ` +
        `Produce new prose to ADD, that flows naturally from the marked span and into the text that follows. Do not repeat or alter the existing text. ${rules} ` +
        `Return ONLY the new prose to insert, wrapped exactly once in ${open} and ${close}, with nothing before or after.`,
    analysis:
        `You are analyzing the marked span of the manuscript in the context of the surrounding text. ` +
        `Write your critique, notes, or observations as plain prose for the writer to read. Do NOT rewrite the manuscript; this is a side note, not body text.`
};

// Factor applied to the selection's token count to size the output budget: a
// replacement is roughly the same length as the source, an insertion can be longer.
const MAXTOKENS_FACTOR = { replacement: 2, insertion: 3.5, analysis: 2 };
// An insertion's length is independent of the selection, so a small span must not starve it.
// maxTokens only caps output, so a generous floor is free.
const MAXTOKENS_MIN = { replacement: 256, insertion: 1024, analysis: 1024 };
const MAXTOKENS_CAP = 4096;

// Tokens kept in reserve beyond the output budget inside the reading size.
const BUDGET_MARGIN = 512;
const DEFAULT_CONTEXT_WINDOW = 8192;

// Characters of bidirectional context kept verbatim around the selection when the
// whole chapter does not fit the budget; the far parts fall to RAG.
const WINDOW_CHARS_EACH_SIDE = 4000;

// The chapter always gets at least this much; retrieved notes keep this share.
const MIN_CHAPTER_TOKENS = 1024;
const RETRIEVAL_SHARE_OF_READING = 0.2;

const RETRIEVED_CONTEXT_HEADER = '--- RETRIEVED CONTEXT ---';
const SECTIONS = {
    profile: '--- PROFILE KNOWLEDGE ---',
    workspace: '--- WORKSPACE KNOWLEDGE ---',
    memory: '--- WORKSPACE MEMORY ---',
    chapters: '--- OTHER CHAPTERS ---',
    chapter: '--- CURRENT CHAPTER (DISTANT PARTS) ---',
    story: '--- STORY CANON (do not contradict) ---',
    world: '--- WORLDBUILD (do not contradict) ---'
};
const SECTION_ORDER = [SECTIONS.world, SECTIONS.story, SECTIONS.profile, SECTIONS.workspace, SECTIONS.memory, SECTIONS.chapters, SECTIONS.chapter];

function makeFence() {
    const suffix = crypto.randomBytes(4).toString('hex');
    return {
        selOpen: `⟦KSEL_${suffix}⟧`,
        selClose: `⟦/KSEL_${suffix}⟧`,
        outOpen: `⟦OUT_${suffix}⟧`,
        outClose: `⟦/OUT_${suffix}⟧`
    };
}

// Last line of defense: no sentinel may ever reach the manuscript.
const SENTINEL_RE = /⟦\/?(?:OUT|KSEL)_[0-9a-f]+⟧/g;
function stripSentinels(text) {
    return (text || '').replace(SENTINEL_RE, '').trim();
}

function computeMaxTokens(selectionText, channel) {
    const factor = MAXTOKENS_FACTOR[channel] || 1.5;
    const floor = MAXTOKENS_MIN[channel] || 256;
    const selTokens = countTokens(selectionText);
    return Math.min(MAXTOKENS_CAP, Math.max(floor, Math.ceil(selTokens * factor) + 64));
}

// Tolerant fence parse: extract the content between the exact OUT tokens, ignoring
// any preamble/whitespace the model may emit around them.
function extractFence(raw, outOpen, outClose) {
    if (!raw) return null;
    const start = raw.indexOf(outOpen);
    if (start === -1) return { content: null, truncated: false };
    const afterOpen = start + outOpen.length;
    const end = raw.indexOf(outClose, afterOpen);
    if (end === -1) {
        // Truncated reply: keep the partial body so the failure path can salvage it.
        return { content: null, truncated: true, partial: raw.slice(afterOpen).trim() };
    }
    return { content: raw.slice(afterOpen, end).trim(), truncated: false };
}

// Whole chapter when it fits, else a verbatim window around the selection plus RAG over the rest.
async function buildChapterContext({ before, markedSpan, after, selOpen, selClose, queryVector, budgetTokens, threshold }) {
    const whole = `${before}${selOpen}${markedSpan}${selClose}${after}`;
    if (countTokens(whole) <= budgetTokens) {
        return { contextText: whole, farChunks: [] };
    }

    const roomChars = Math.max(0, budgetTokens - countTokens(markedSpan)) * 3.5;
    const charsEachSide = Math.min(WINDOW_CHARS_EACH_SIDE, Math.floor(roomChars / 2));
    const nearBefore = charsEachSide > 0 ? before.slice(-charsEachSide) : '';
    const nearAfter = after.slice(0, charsEachSide);
    const farBefore = before.slice(0, before.length - nearBefore.length);
    const farAfter = after.slice(nearAfter.length);

    let farChunks = [];
    const farText = `${farBefore}\n\n${farAfter}`.trim();
    if (farText.length > 0 && queryVector) {
        const pieces = chunkText(farText);
        let vectors = [];
        try { vectors = await generateEmbeddingVectors(pieces); } catch (e) { vectors = []; }
        const candidates = pieces.map((text, i) => ({
            id: `live_${i}`,
            source: 'current chapter',
            text,
            createdAt: 0,
            vector: vectors[i] || []
        }));
        farChunks = fuseAndRank(queryVector, candidates, null, threshold, 5);
    }

    const windowText = `${nearBefore}${selOpen}${markedSpan}${selClose}${nearAfter}`;
    return { contextText: windowText, farChunks };
}

function loadDirectives(workspaceId) {
    try {
        const rows = db.prepare(
            'SELECT text FROM pinned_directives WHERE workspaceId = ? AND enabled != 0 ORDER BY position, createdAt'
        ).all(workspaceId);
        return rows.map(r => r.text).filter(Boolean);
    } catch (e) {
        return [];
    }
}

// Query = selection + intermediate prompt. Results are budget items, fitted by score.
async function gatherRag({ profileId, workspaceId, currentDocId, retrievalQuery, queryVector, threshold, focusText = '', aroundText = '', readsArchiveOf = () => true }) {
    const items = [];
    const add = (section, results) => {
        for (const r of results || []) {
            if (r && r.text) items.push({ section, text: r.text, tier: 1, score: Number(r.fusionScore ?? r.score) || 0 });
        }
    };
    try {
        // Sheets of what the span names come before any search result; a long one is cut, not dropped.
        const { namedSheets } = require('../../dist-main/main/features/narrative/retrieval/named-sheets');
        for (const entry of namedSheets(db, workspaceId, { focus: focusText, around: aroundText })) {
            items.push(entry.tier === 'sheet'
                ? { section: SECTIONS.world, text: entry.text, tier: 0, score: 1, truncatable: true }
                : { section: SECTIONS.world, text: entry.text, tier: 1, score: 1 });
        }
    } catch (e) {
        console.warn('[Writing Desk] Worldbuild entries unavailable:', e.message);
    }
    try {
        add(SECTIONS.profile, await executeHybridSearch(retrievalQuery, profileId, 'profile_kb', threshold, 5));
    } catch (e) { }
    try {
        add(SECTIONS.workspace, await executeHybridSearch(retrievalQuery, workspaceId, 'chat_kb', threshold, 5));
    } catch (e) { }
    try {
        // Enable the tag boost, as the chat path does.
        // Notes always; a summary only when its conversation is one the Desk is set to read.
        const blocks = new Map(parseMemoryBlocks(db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(workspaceId)?.memoryBlocks)
            .filter(block => block && block.id).map(block => [block.id, block]));
        const memory = await executeHybridSearch(retrievalQuery, workspaceId, 'chat_memory', threshold, 5, true);
        add(SECTIONS.memory, (memory || []).filter(result => {
            const block = blocks.get(result.memoryBlockId);
            return !block || block.type !== 'summarized' || readsArchiveOf(threadOfBlock(block));
        }));
    } catch (e) { }
    try {
        const siblingIds = db.prepare(
            'SELECT id FROM documents WHERE workspaceId = ? AND id != ? AND id NOT IN (SELECT document_id FROM in_world_texts)'
        ).all(workspaceId, currentDocId).map(r => r.id);
        if (siblingIds.length) {
            // Chapter indexing tags sibling chapters too, so they take the same tag boost.
            add(SECTIONS.chapters, await executeMultiOwnerSearch(retrievalQuery, siblingIds, 'document', threshold, 5, true));
        }
    } catch (e) { }
    try {
        // A vector of another engine has another size, so the story is then searched by its words only.
        const { storyCanonPassages } = require('../../dist-main/main/features/narrative/umwelt/story-text');
        add(SECTIONS.story, storyCanonPassages(db, workspaceId, retrievalQuery, queryVector));
    } catch (e) { }
    return items;
}

function loadActiveChatWindow(workspaceId) {
    try {
        const chat = db.prepare('SELECT memoryBlocks FROM chats WHERE id = ?').get(workspaceId);
        const messages = readThreadMessages(db, workspaceId, 'chat', 'id, role, content, excluded');
        // Same live-history rule as the chat; reasoning never goes back to a model.
        return selectActiveMessages(messages, threadSummaryBlocks(parseMemoryBlocks(chat && chat.memoryBlocks), 'chat'))
            .map(m => ({ role: m.role, content: stripReasoning(m.content) }));
    } catch (e) {
        return [];
    }
}

// Returns only the proposed text and channel: no message is saved and the chat is untouched.
async function runWritingDeskInvocation({
    documentId,
    workspaceId,
    before,
    selection,
    spanContent,
    format,
    after,
    fromPos,
    toPos,
    profileId,
    intermediatePrompt,
    resultChannel,
    abortSignal
}) {
    const profile = db.prepare('SELECT * FROM writing_profiles WHERE id = ?').get(profileId);
    if (!profile) throw new Error(`Writing profile not found: ${profileId}`);

    const channel = resultChannel || 'replacement';
    const chatRow = db.prepare(`
        SELECT wdContextWindow, wdUseChatHistory, maxContext, wdHistorySource, wdHistoryShare, wdHistorySplit, wdHistorySummaries
        FROM chats WHERE id = ?
    `).get(workspaceId);
    const readingSize = (chatRow && chatRow.wdContextWindow) || DEFAULT_CONTEXT_WINDOW;
    // Which conversations the Desk reads is a workspace setting. Turning history off is the
    // biggest lever against a conversation's language or topic bleeding into edits.
    const historySettings = readHistorySettings(chatRow);
    const readsChat = ['chat', 'both'].includes(historySettings.deskSource);
    const readsRoleplay = ['roleplay', 'both'].includes(historySettings.deskSource);
    const readsArchiveOf = thread => historySettings.deskSummaries && (thread === 'roleplay' ? readsRoleplay : readsChat);
    const workspaceLimit = normalizeMaxApiPayload(chatRow && chatRow.maxContext);
    const payload = resolvePayloadLimit({ apiProfileId: profile.apiProfileId, model: profile.model, maxPayloadTokens: workspaceLimit });
    const { selOpen, selClose, outOpen, outClose } = makeFence();

    // The model sees + echoes the formatted span, so size the output budget on it.
    const formatRules = format === 'html' ? HTML_RULES : MD_RULES;
    const markedSpan = spanContent || selection;
    const maxTokens = computeMaxTokens(markedSpan, channel);
    const threshold = 0.3;

    const retrievalQuery = `${selection}\n${intermediatePrompt || ''}`.trim();

    let queryVector = null;
    try {
        queryVector = await generateEmbeddingVector(retrievalQuery, true);
    } catch (e) { }

    const directives = loadDirectives(workspaceId);
    const channelInstruction = channel === 'analysis'
        ? CHANNEL_INSTRUCTIONS.analysis
        : CHANNEL_INSTRUCTIONS[channel](outOpen, outClose, formatRules);

    // Injected twice: restating directives near the instruction is what makes the model honor them.
    const directivesBlock = directives.length
        ? `--- PERMANENT DIRECTIVES (always honor) ---\n${directives.map(d => `- ${d}`).join('\n')}`
        : '';

    let baseSystemPrompt = profile.systemPrompt || '';
    if (directivesBlock) {
        baseSystemPrompt += `\n\n${directivesBlock}`;
    }
    const taskBlock = `\n\n--- TASK ---\n${channelInstruction}`;
    const promptTail =
        (directivesBlock ? `\n\n${directivesBlock}` : '') +
        `\n\n--- INSTRUCTION ---\n${intermediatePrompt || 'Apply the profile\'s purpose to the marked span.'}`;

    // The chapter gets what the fixed part leaves, minus the share kept for notes.
    const coreTokens = countTokens(baseSystemPrompt + taskBlock) + countTokens(promptTail);
    const retrievalReserve = Math.floor(readingSize * RETRIEVAL_SHARE_OF_READING);
    const chapterBudget = Math.max(
        MIN_CHAPTER_TOKENS,
        readingSize - maxTokens - BUDGET_MARGIN - coreTokens - retrievalReserve
    );

    const { contextText, farChunks } = await buildChapterContext({
        before, markedSpan, after, selOpen, selClose, queryVector, budgetTokens: chapterBudget, threshold
    });
    const chapterTokens = countTokens(contextText);

    const ragItems = await gatherRag({
        profileId: profile.id, workspaceId, currentDocId: documentId, retrievalQuery, queryVector, threshold, readsArchiveOf,
        focusText: `${markedSpan}\n${intermediatePrompt || ''}`, aroundText: contextText
    });
    for (const chunk of farChunks) {
        ragItems.push({ section: SECTIONS.chapter, text: chunk.text, tier: 0, score: Number(chunk.fusionScore ?? chunk.score) || 0 });
    }
    const retrievalBudget = Math.max(
        retrievalReserve,
        readingSize - maxTokens - BUDGET_MARGIN - coreTokens - chapterTokens
    );
    const packedRag = packContextItems(ragItems, retrievalBudget, { estimate: countTokens });
    const retrieved = renderContextSections(packedRag.kept, SECTION_ORDER);
    const retrieval = describeRetrieval(ragItems, packedRag, retrievalBudget);

    // The active chat window travels as chatHistory, never inside the system prompt.
    let systemPrompt = baseSystemPrompt;
    if (retrieved) {
        systemPrompt += `\n\n${RETRIEVED_CONTEXT_HEADER}\n${retrieved}`;
    }
    systemPrompt += taskBlock;

    const newPrompt = `${contextText}${promptTail}`;
    const correctionSuffix = `\n\nIMPORTANT: your previous reply was not wrapped correctly. Return ONLY the result wrapped exactly once in ${outOpen} and ${outClose}.`;

    // Must fit the payload limit with room for the retry at the output cap.
    const budgetInput = {
        maxPayloadTokens: payload.limit,
        configuredPayloadTokens: payload.configured,
        tokenRatio: payload.ratio,
        limitSource: payload.source,
        systemPrompt,
        newPrompt: newPrompt + correctionSuffix,
        outputTokens: getReservedOutputTokens({ maxTokens: MAXTOKENS_CAP })
    };
    assertPayloadWithinLimit({
        ...budgetInput,
        breakdown: { fixed: coreTokens + chapterTokens, retrieved: packedRag.usedTokens, history: 0 }
    });

    // History gets its share or what the chapter and notes left unused, whichever is more, capped by
    // the payload limit. The Roleplay goes in as system reference text; the Chat as recent messages.
    let activeWindow = [];
    let historyRead = null;
    if (readsChat || readsRoleplay) {
        const unusedReading = readingSize - maxTokens - BUDGET_MARGIN - coreTokens - chapterTokens - packedRag.usedTokens;
        const historyRoom = Math.max(0, Math.min(
            getAvailableHistoryTokens(budgetInput),
            Math.max(Math.floor(readingSize * historySettings.deskShare / 100), unusedReading)
        ));
        const roleplayRoom = readsRoleplay ? (readsChat ? Math.floor(historyRoom * historySettings.deskRoleplaySplit / 100) : historyRoom) : 0;
        historyRead = { room: historyRoom, roleplay: null, chatSummaries: null, chatMessages: 0 };
        let spent = 0;
        const addReference = (slice) => {
            if (!slice.text) return;
            systemPrompt += `\n\n${slice.text}`;
            spent += slice.tokens;
        };
        if (roleplayRoom > 0) {
            const slice = renderHistorySlice({
                history: loadThreadHistory(db, workspaceId, 'roleplay'),
                room: roleplayRoom,
                includeSummaries: historySettings.deskSummaries,
                estimate: countTokens,
                strip: stripReasoning,
                heading: 'THE ROLEPLAY (reference)'
            });
            addReference(slice);
            historyRead.roleplay = { tokens: slice.tokens, messages: slice.messages, summaries: slice.summaries };
        }
        if (readsChat) {
            if (historySettings.deskSummaries) {
                const chatHistory = loadThreadHistory(db, workspaceId, 'chat');
                const slice = renderHistorySlice({
                    history: { messages: [], summaries: chatHistory.summaries },
                    room: Math.floor((historyRoom - roleplayRoom) * 0.35),
                    estimate: countTokens,
                    heading: 'EARLIER IN THE CHAT (reference)'
                });
                addReference(slice);
                historyRead.chatSummaries = { tokens: slice.tokens, summaries: slice.summaries };
            }
            const windowBudget = Math.max(0, Math.min(
                historyRoom - spent,
                getAvailableHistoryTokens({ ...budgetInput, systemPrompt })
            ));
            activeWindow = selectRecentWithinBudget(loadActiveChatWindow(workspaceId), windowBudget, {
                estimate: countTokens,
                overhead: PAYLOAD_BUDGET_CONTRACT.messageOverheadTokens
            }).selected.map(({ message, text }) => ({ role: message.role, content: text }));
            historyRead.chatMessages = activeWindow.length;
        }
    }

    const callApi = (budget, prompt = newPrompt) => sendApiRequest({
        apiProfileId: profile.apiProfileId,
        model: profile.model,
        systemPrompt,
        chatHistory: activeWindow,
        newPrompt: prompt,
        temperature: profile.temperature,
        maxTokens: budget,
        maxPayloadTokens: workspaceLimit,
        payloadLimit: payload,
        manualMode: profile.manualMode === 1,
        manualJson: profile.manualJson,
        abortSignal,
        includeResponseMetadata: true,
        sessionKey: workspaceId
    });
    // Reasoning a model returns alongside the reply never reaches the manuscript or a
    // note, and cannot carry a stray fence token into the parse.
    const readReply = (result) => ({
        text: stripReasoning(typeof result === 'string' ? result : (result?.content || '')),
        truncated: Boolean(result?.truncated)
    });

    // Every call is counted, retries included, so the readout shows what the result really cost.
    const calls = [];
    const call = async (reason, budget, prompt) => {
        const result = await callApi(budget, prompt);
        calls.push(describeCall(reason, result, { systemPrompt, history: activeWindow, prompt: prompt || newPrompt }));
        return readReply(result);
    };
    const debug = () => ({
        usage: summarizeCalls(calls),
        calls,
        input: {
            instructions: coreTokens,
            chapter: chapterTokens,
            retrieved: packedRag.usedTokens,
            history: activeWindow.reduce((sum, message) => sum + countTokens(message.content || ''), 0)
        },
        limit: { payload: payload.limit, source: payload.source, output: maxTokens, outputCap: MAXTOKENS_CAP },
        retrieval,
        historyRead: historyRead ? { source: historySettings.deskSource, ...historyRead } : null
    });

    let reply = await call('first', maxTokens);

    // Analysis: the whole response is the note; a truncated one is retried at the cap.
    if (channel === 'analysis') {
        if (reply.truncated && maxTokens < MAXTOKENS_CAP) {
            reply = await call('output-cap', MAXTOKENS_CAP);
        }
        const note = reply.text.trim();
        if (!note) {
            throw new Error('The model returned an empty analysis. Nothing was saved; try again.');
        }
        return {
            channel,
            status: reply.truncated ? 'flagged' : 'ok',
            proposedText: reply.truncated ? `${note}\n\n_This analysis reached the output limit and may be incomplete._` : note,
            fromPos,
            toPos,
            debug: debug()
        };
    }

    let parsed = extractFence(reply.text, outOpen, outClose);

    // Truncation means it wanted more room: retry straight at the cap.
    if (parsed && parsed.truncated && maxTokens < MAXTOKENS_CAP) {
        reply = await call('output-cap', MAXTOKENS_CAP);
        parsed = extractFence(reply.text, outOpen, outClose);
    }

    // No valid fence → one free correction retry asking for the fence explicitly.
    if (!parsed || parsed.content == null) {
        // Hold the truncated body from the earlier attempt in case the retry also fails.
        const priorPartial = parsed && parsed.partial;
        const correction = await call('correction', maxTokens, `${newPrompt}${correctionSuffix}`);
        parsed = extractFence(correction.text, outOpen, outClose);
        if (!parsed || parsed.content == null) {
            // Salvage the cleanest partial, sentinel-stripped, and flag it as possibly incomplete.
            const salvage = (parsed && parsed.partial) || priorPartial || correction.text || reply.text || '';
            return { channel, status: 'flagged', proposedText: stripSentinels(salvage), fromPos, toPos, debug: debug() };
        }
    }

    return { channel, status: 'ok', proposedText: stripSentinels(parsed.content), fromPos, toPos, debug: debug() };
}

// Provider numbers when the reply carries them, the local estimate otherwise.
function describeCall(reason, result, { systemPrompt, history, prompt }) {
    const reported = Boolean(result && typeof result === 'object' && result.usage);
    const text = typeof result === 'string' ? result : (result?.content || '');
    const estimatedInput = countTokens(systemPrompt) + countTokens(prompt)
        + (history || []).reduce((sum, message) => sum + countTokens(message.content || ''), 0);
    return {
        reason,
        input: reported ? (result.totalInputTokens ?? result.inputTokens ?? 0) : estimatedInput,
        output: reported ? (result.outputTokens || 0) : countTokens(text),
        cacheRead: reported ? (result.cacheReadTokens || 0) : 0,
        cacheWrite: reported ? (result.cacheWriteTokens || 0) : 0,
        truncated: Boolean(result?.truncated),
        accuracy: reported ? 'reported' : 'estimated'
    };
}

function summarizeCalls(calls) {
    const sum = key => calls.reduce((total, c) => total + (c[key] || 0), 0);
    const input = sum('input');
    const output = sum('output');
    return {
        input,
        output,
        total: input + output,
        cacheRead: sum('cacheRead'),
        cacheWrite: sum('cacheWrite'),
        accuracy: calls.every(c => c.accuracy === 'reported') ? 'reported' : 'estimated'
    };
}

const SECTION_KEYS = Object.fromEntries(Object.entries(SECTIONS).map(([key, header]) => [header, key]));
const PREVIEW_CHARS = 280;

// packContextItems keeps each item's input position, which is how a kept item is matched back.
function describeRetrieval(items, packed, budget) {
    const keptPositions = new Set(packed.kept.map(item => item.position));
    const sources = {};
    const detail = items.map((item, position) => {
        const source = SECTION_KEYS[item.section] || 'other';
        const sent = keptPositions.has(position);
        sources[source] = sources[source] || { found: 0, sent: 0 };
        sources[source].found += 1;
        if (sent) sources[source].sent += 1;
        return { source, score: Number(item.score) || 0, sent, text: String(item.text || '').slice(0, PREVIEW_CHARS) };
    });
    return { budget, used: packed.usedTokens, found: items.length, sent: packed.kept.length, sources, items: detail };
}

module.exports = { runWritingDeskInvocation };
