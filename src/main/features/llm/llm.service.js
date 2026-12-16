const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { undiciFetch, generationDispatcher } = require('./http-client');
const { getResponseMetadata } = require('./response-metadata');
const { LOCAL_STOP_SEQUENCES, cutAtTurnMarker, isLearnedReasoningModel, learnReasoningModel, parseExtraHeaders, spentOnReasoning } = require('./connection-options');
const { version: APP_VERSION } = require('../../../../package.json');
const { openAiResponseFormat, applyBedrockStructuredOutput, claudeCompatibleSchema, geminiResponseSchema } = require('./structured-output');
const { assertPayloadWithinLimit, estimatePayloadTokens, normalizeMaxApiPayload, safetyMarginFor } = require('./payload-budget');
const { tokenRatio, recordTokenCount, correctedLimit, useTokenCalibrationStore } = require('./token-calibration');
const { bedrockFormat, supportsNativeTools, applyConversation, applyCacheBreakpoint, readToolReply, readUsage, flattenConversation } = require('./tool-conversation');
const { cacheModeFor, isLongTtlRefused, markLongTtlRefused, planPromptCache, recordCacheOutcome } = require('./prompt-cache');
const { detectedContextWindow } = require('./local-context-window');
const { stripSpoilerMarkers } = require('../../../../dist-main/shared/spoilers');

function getDatabase() {
    return require('../../database');
}

function getMimeType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.png': return 'image/png';
        case '.jpg':
        case '.jpeg': return 'image/jpeg';
        case '.webp': return 'image/webp';
        case '.gif': return 'image/gif';
        default: return 'image/jpeg';
    }
}

// gpt-5 and o-series reject max_tokens; matched by name so new variants are covered.
function needsMaxCompletionTokens(model) {
    if (!model) return false;
    // Strip a provider prefix like "openai/" (OpenRouter uses vendor-slugged ids).
    const m = model.toLowerCase().split('/').pop();
    return m.startsWith('gpt-5') || /^o[1-9]($|[-.])/.test(m);
}

// Claude Opus 4.7+, Sonnet 5 and Fable return 400 for non-default temperature/top_p/top_k.
// Only ids known to predate that keep sampling, so unknown or future ids omit it.
function claudeRejectsSampling(model) {
    const m = String(model || '').toLowerCase();
    if (/claude-(?:instant|v[12]|[123][-.])/.test(m)) return false;
    const version = m.match(/claude-(?:opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2}))?(?!\d)/);
    if (!version) return true;
    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);
    return !(major < 4 || (major === 4 && minor <= 6));
}

// Reasoning models count thinking inside the output limit, so they get headroom on top.
// Only generated tokens are billed, so unused headroom is free.
const REASONING_OUTPUT_HEADROOM = 8192;
const GEMINI_MAX_OUTPUT_TOKENS = 65536;
const DEFAULT_OUTPUT_TOKENS = 1000;

function isGeminiThinkingModel(model) {
    if (!model) return false;
    const m = String(model).toLowerCase().split('/').pop();
    return /^gemini-(?:2\.5|[3-9])(?:[.-]|$)/.test(m);
}

// Excludes reasoning headroom, which would block small-limit workspaces.
function requestedOutputTokens(maxTokens) {
    return Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
        ? Math.floor(Number(maxTokens))
        : DEFAULT_OUTPUT_TOKENS;
}

// Open-weight models that think before answering, by the names local servers and OpenRouter use.
// Qwen3 Instruct builds do not think, so they are left out.
function isOpenReasoningModel(model) {
    if (!model) return false;
    const m = String(model).toLowerCase().split('/').pop();
    if (/^qwen3/.test(m)) return !/instruct/.test(m);
    return /^(?:qwq|deepseek-r1|gpt-oss|magistral|glm-z1|glm-4\.[5-9]|exaone-deep)/.test(m)
        || /(?:^|[-_:.])(?:r1-distill|reasoning|thinking)(?:$|[-_:.])/.test(m);
}

// `reasoning` is the connection's setting: 'auto' trusts the name or what a reply showed, 'always'
// and 'never' are for names that say nothing.
function providerOutputLimit(provider, model, maxTokens, { reasoning = 'auto', learned = false } = {}) {
    const requested = requestedOutputTokens(maxTokens);
    const normalizedProvider = String(provider || '').toLowerCase();
    const openReasoning = reasoning === 'always' || (reasoning !== 'never' && (learned || isOpenReasoningModel(model)));
    if (['openai', 'openrouter', 'local'].includes(normalizedProvider)
        && (needsMaxCompletionTokens(model) || (normalizedProvider !== 'openai' && openReasoning))) {
        return requested + REASONING_OUTPUT_HEADROOM;
    }
    if (['google ai', 'vertex ai'].includes(normalizedProvider) && isGeminiThinkingModel(model)) {
        return Math.min(GEMINI_MAX_OUTPUT_TOKENS, requested + REASONING_OUTPUT_HEADROOM);
    }
    return requested;
}

// The reasoning headroom is outside the payload budget, so on a known window it shrinks to what the
// prompt leaves. A local server asked for more than its window answers with nothing.
function fitOutputToWindow(outputTokens, requested, { contextWindow, inputTokens, tokenRatio = 1 }) {
    if (!contextWindow || outputTokens <= requested) return outputTokens;
    const input = Math.ceil(Number(inputTokens || 0) * Math.max(1, Number(tokenRatio) || 1));
    const room = Math.floor(contextWindow - input - safetyMarginFor(contextWindow));
    return Math.max(requested, Math.min(outputTokens, room));
}

// The effective limit is the smaller of the connection window and the workspace limit. A local
// connection with none set uses the size its server reports.
function connectionContextWindow(apiProfile, model = null) {
    const value = Number(apiProfile?.contextWindow);
    if (Number.isFinite(value) && value > 0) return Math.floor(value);
    return detectedContextWindow(apiProfile?.id, model);
}

// `configured` is what the user set; `limit` is that number divided by how much more this model
// counts than the local estimate, so every budget derived from it shrinks together.
// A caller that names no limit gets the default workspace limit, so no request goes unchecked.
function payloadLimitFor(apiProfile, maxPayloadTokens, { model = null, protocol = 'text' } = {}) {
    const workspace = normalizeMaxApiPayload(maxPayloadTokens);
    const connection = connectionContextWindow(apiProfile, model);
    const fromConnection = connection !== null && normalizeMaxApiPayload(connection) < workspace;
    const configured = fromConnection ? normalizeMaxApiPayload(connection) : workspace;
    const ratio = tokenRatio({ apiProfileId: apiProfile?.id, model, protocol });
    return {
        limit: correctedLimit(configured, ratio),
        configured,
        ratio,
        source: fromConnection ? 'connection' : 'workspace'
    };
}

function loadApiProfile(apiProfileId, dependencies = {}) {
    const db = dependencies.database || getDatabase();
    try {
        return db.prepare('SELECT * FROM api_profiles WHERE id = ?').get(apiProfileId) || null;
    } catch (e) {
        return null;
    }
}

// Budget math outside this module must measure exactly what buildRequest checks.
function resolvePayloadLimit({ apiProfileId, model = null, protocol = 'text', maxPayloadTokens }, dependencies = {}) {
    const database = dependencies.database || getDatabase();
    useTokenCalibrationStore(database);
    return payloadLimitFor(loadApiProfile(apiProfileId, { database }), maxPayloadTokens, { model, protocol });
}

// Images are reserved at a flat size, and Manual JSON and schemas change the body after it is measured.
function isMeasurableRequest({ attachedImages, manualMode, manualJson, jsonMode, jsonSchema }) {
    if (attachedImages && attachedImages.length) return false;
    if (manualMode && String(manualJson || '').trim()) return false;
    return !jsonMode && !jsonSchema;
}

// Only a reply the provider accepted teaches the ratio. A count that fills the connection's window
// may be one the server truncated to fit, which would teach a ratio that is too low.
function learnFromReportedTokens(tokenSample, reportedInputTokens) {
    if (!tokenSample || reportedInputTokens == null) return null;
    const { contextWindow, outputTokens } = tokenSample;
    if (contextWindow && Number(reportedInputTokens) + outputTokens + safetyMarginFor(contextWindow) >= contextWindow) return null;
    return recordTokenCount(tokenSample.parts, tokenSample.inputTokens, reportedInputTokens);
}

function getReservedOutputTokens({ maxTokens }) {
    return requestedOutputTokens(maxTokens);
}

// Workspace variables ({{name}}) are expanded before a request is measured or sent.
function createPromptVariableResolver(database) {
    let variables = [];
    try {
        variables = database.prepare('SELECT key, value FROM variables').all().map(variable => ({
            regex: new RegExp(`\\{\\{\\s*${String(variable.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g'),
            value: String(variable.value ?? '')
        }));
    } catch (e) {
        console.error("Error resolving dynamic variables:", e);
    }
    return (text) => {
        if (!text || !variables.length) return text;
        let result = text;
        for (const variable of variables) result = result.replace(variable.regex, () => variable.value);
        return result;
    };
}

// Accepts a bare base (.../v1) or a full endpoint. kind = 'chat' | 'embeddings'.
function resolveEndpoint(baseUrl, kind) {
    if (!baseUrl) return null;
    const want = kind === 'embeddings' ? '/embeddings' : '/chat/completions';
    const other = kind === 'embeddings' ? '/chat/completions' : '/embeddings';
    const trimmed = baseUrl.replace(/\/+$/, '');
    if (trimmed.endsWith(want)) return trimmed;
    if (trimmed.endsWith(other)) return trimmed.slice(0, -other.length) + want;
    return trimmed + want;
}

function resolveOpenAiCompatibleEndpoint(baseUrl, provider, kind) {
    const normalizedProvider = String(provider || '').toLowerCase();
    const customEndpoint = resolveEndpoint(String(baseUrl || '').trim(), kind);
    if (customEndpoint) return customEndpoint;
    if (normalizedProvider === 'local') {
        throw new Error("Local API connections require a Base URL, such as http://127.0.0.1:5001/v1.");
    }
    if (normalizedProvider === 'openrouter') {
        return `https://openrouter.ai/api/v1/${kind === 'embeddings' ? 'embeddings' : 'chat/completions'}`;
    }
    return `https://api.openai.com/v1/${kind === 'embeddings' ? 'embeddings' : 'chat/completions'}`;
}

// Reasoning is left whole; only the reply after it is cut.
function cutReplyAtTurnMarker(text) {
    const close = text.search(/<\/think>/i);
    if (close === -1) return cutAtTurnMarker(text);
    const end = close + '</think>'.length;
    return text.slice(0, end) + cutAtTurnMarker(text.slice(end));
}

function readCustomConfig(apiProfile) {
    if (!apiProfile?.customConfig) return {};
    try {
        return JSON.parse(getDatabase().decryptApiKey(apiProfile.customConfig)) || {};
    } catch {
        return {};
    }
}

function buildOpenAiCompatibleHeaders(apiKey, extraHeaders = null, sessionKey = null) {
    const headers = { "Content-Type": "application/json", "User-Agent": `Kallamo/${APP_VERSION}` };
    const normalizedKey = String(apiKey || '').trim();
    if (normalizedKey) headers.Authorization = `Bearer ${normalizedKey}`;
    return { ...headers, ...parseExtraHeaders(extraHeaders, { sessionKey }) };
}

async function readHttpErrorMessage(response) {
    const fallback = response.statusText || `HTTP ${response.status}`;
    let body = '';
    try {
        body = (await response.text()).trim();
    } catch {
        return fallback;
    }
    if (!body) return fallback;
    try {
        const data = JSON.parse(body);
        return data?.error?.message || data?.message || body;
    } catch {
        return body;
    }
}

async function getGcpAccessToken(serviceAccountJsonStr) {
    if (!serviceAccountJsonStr) {
        throw new Error("GCP Service Account JSON is empty.");
    }
    const sa = JSON.parse(serviceAccountJsonStr);
    const jwtHeader = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");

    const nowSecs = Math.floor(Date.now() / 1000);
    const jwtClaim = Buffer.from(JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/cloud-platform",
        aud: "https://oauth2.googleapis.com/token",
        exp: nowSecs + 3600,
        iat: nowSecs
    })).toString("base64url");

    const signatureInput = `${jwtHeader}.${jwtClaim}`;
    const sign = crypto.createSign("RSA-SHA256");
    sign.update(signatureInput);
    const signature = sign.sign(sa.private_key, "base64url");

    const assertion = `${signatureInput}.${signature}`;

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${assertion}`
    });

    if (!tokenRes.ok) {
        const errText = await tokenRes.text();
        throw new Error(`GCP OAuth Token exchange failed: ${errText}`);
    }

    const tokenData = await tokenRes.json();
    return tokenData.access_token;
}

function hmac(key, string, encoding) {
    return crypto.createHmac("sha256", key).update(string).digest(encoding);
}

function hash(string) {
    return crypto.createHash("sha256").update(string).digest("hex");
}

function awsSignV4({ accessKeyId, secretAccessKey, region, service, method, path, headers, body }) {
    const amzDate = new Date().toISOString().replace(/[:\-]|\.\d{3}/g, "");
    const dateStamp = amzDate.substr(0, 8);

    headers["x-amz-date"] = amzDate;
    headers["x-amz-content-sha256"] = hash(body);

    const canonicalUri = path;
    const canonicalQueryString = "";

    const sortedHeaderNames = Object.keys(headers).map(h => h.toLowerCase()).sort();
    const canonicalHeaders = sortedHeaderNames.map(h => {
        const originalName = Object.keys(headers).find(k => k.toLowerCase() === h);
        return `${h}:${headers[originalName].toString().trim()}`;
    }).join("\n") + "\n";

    const signedHeaders = sortedHeaderNames.join(";");
    const payloadHash = hash(body);

    const canonicalRequest = [
        method,
        canonicalUri,
        canonicalQueryString,
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        credentialScope,
        hash(canonicalRequest)
    ].join("\n");

    const kDate = hmac("AWS4" + secretAccessKey, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, "aws4_request");
    const signature = hmac(kSigning, stringToSign, "hex");

    headers["Authorization"] = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

// jsonMode never prepends reasoning: braces inside it break object extraction. A withheld reply
// throws; an empty one returns '' so callers can tell a spent output budget from a failure.
function parseResponse(data, provider, jsonMode = false) {
    const withReasoning = (reasoning, content) => (reasoning && !jsonMode ? `<think>${reasoning}</think>${content}` : content);
    switch (provider.toLowerCase()) {
        case 'openai':
        case 'openrouter':
        case 'local': {
            if (data?.error) throw responseError(`The provider returned an error: ${providerErrorMessage(data.error)}`, 'PROVIDER_ERROR');
            const choice = data?.choices?.[0];
            const message = choice?.message;
            if (!message) throw responseError('The provider response contained no message.', 'MALFORMED_RESPONSE');
            const content = typeof message.content === 'string' ? message.content : textOfParts(message.content, false);
            if (!content && message.refusal) throw responseError(`The model declined to answer: ${message.refusal}`, 'MODEL_REFUSAL');
            if (!content && String(choice.finish_reason || '').toUpperCase() === 'CONTENT_FILTER') {
                throw responseError('The provider filtered this reply (content_filter).', 'PROVIDER_BLOCKED');
            }
            return withReasoning(message.reasoning_content || message.reasoning, content);
        }
        case 'anthropic': {
            if (data?.type === 'error' || data?.error) throw responseError(`The provider returned an error: ${providerErrorMessage(data.error)}`, 'PROVIDER_ERROR');
            if (!Array.isArray(data?.content)) throw responseError('The provider response contained no content.', 'MALFORMED_RESPONSE');
            const text = data.content.filter(block => block?.type === 'text').map(block => block.text || '').join('');
            const thinking = data.content.filter(block => block?.type === 'thinking').map(block => block.thinking || '').join('');
            if (!text && String(data.stop_reason || '').toUpperCase() === 'REFUSAL') {
                throw responseError('The model declined to answer.', 'MODEL_REFUSAL');
            }
            return withReasoning(thinking, text);
        }
        case 'google ai':
        case 'vertex ai': {
            if (data?.error) throw responseError(`The provider returned an error: ${providerErrorMessage(data.error)}`, 'PROVIDER_ERROR');
            const candidate = data?.candidates?.[0];
            if (!candidate) {
                const blockReason = data?.promptFeedback?.blockReason;
                throw blockReason
                    ? responseError(`The provider blocked this prompt (${blockReason}).`, 'PROVIDER_BLOCKED')
                    : responseError('The provider response contained no candidates.', 'MALFORMED_RESPONSE');
            }
            const parts = candidate.content?.parts;
            const text = textOfParts(parts, false);
            const reason = String(candidate.finishReason || '').toUpperCase();
            if (!text && BLOCKING_FINISH_REASONS.has(reason)) {
                throw responseError(`The provider stopped this reply (${reason}).`, 'PROVIDER_BLOCKED');
            }
            return withReasoning(textOfParts(parts, true), text);
        }
        case 'aws bedrock': {
            if (Array.isArray(data?.choices) || data?.error) return parseResponse(data, 'openai', jsonMode);
            if (Array.isArray(data?.content)) {
                return data.content.filter(block => typeof block?.text === 'string').map(block => block.text).join('');
            }
            if (typeof data?.generation === 'string') return data.generation;
            throw responseError('The AWS Bedrock response had an unexpected format.', 'MALFORMED_RESPONSE');
        }
        default:
            throw responseError(`Responses from the provider '${provider}' cannot be read.`, 'MALFORMED_RESPONSE');
    }
}

// Finish reasons that mean the provider withheld the reply, as opposed to cutting
// it short at the output limit.
const BLOCKING_FINISH_REASONS = new Set([
    'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'LANGUAGE', 'OTHER'
]);

function responseError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function providerErrorMessage(error) {
    if (!error) return 'unknown error';
    if (typeof error === 'string') return error;
    return error.message || error.status || JSON.stringify(error);
}

function textOfParts(parts, thoughts) {
    return (Array.isArray(parts) ? parts : [])
        .filter(part => Boolean(part?.thought) === thoughts)
        .map(part => (typeof part?.text === 'string' ? part.text : ''))
        .join('');
}

// Stateless: the reader handles line splitting, `data:` and [DONE].
// finishReason and error let streaming treat cut-off or failed replies like the non-streaming path.
function parseStreamChunk(obj, provider) {
    // `usage` is the raw frame: Anthropic splits it across message_start and message_delta, so callers merge it.
    const empty = { contentDelta: '', reasoningDelta: '', done: false, finishReason: null, error: null, inputTokens: null, usage: null };
    try {
        switch (provider.toLowerCase()) {
            case 'openai':
            case 'openrouter':
            case 'local': {
                if (obj?.error) return { ...empty, error: providerErrorMessage(obj.error) };
                // Usage arrives on a chunk with no choice (OpenAI) or on the last choice (llama.cpp).
                const inputTokens = obj?.usage ? readUsage(provider, obj).totalInputTokens : null;
                const choice = obj.choices && obj.choices[0];
                const usage = obj?.usage || null;
                if (!choice) return { ...empty, inputTokens, usage };
                const delta = choice.delta || {};
                return {
                    contentDelta: typeof delta.content === 'string' ? delta.content : '',
                    reasoningDelta: delta.reasoning_content || delta.reasoning || '',
                    done: choice.finish_reason != null,
                    finishReason: choice.finish_reason ?? null,
                    error: null,
                    inputTokens,
                    usage
                };
            }
            case 'anthropic': {
                if (obj.type === 'error') return { ...empty, error: providerErrorMessage(obj.error) };
                if (obj.type === 'message_start') {
                    return { ...empty, inputTokens: readUsage(provider, obj.message).totalInputTokens, usage: obj.message?.usage || null };
                }
                if (obj.type === 'content_block_delta') {
                    const d = obj.delta || {};
                    return {
                        ...empty,
                        contentDelta: d.type === 'text_delta' ? (d.text || '') : '',
                        reasoningDelta: d.type === 'thinking_delta' ? (d.thinking || '') : ''
                    };
                }
                // Usage on message_delta is cumulative, so when it carries input tokens they supersede message_start.
                if (obj.type === 'message_delta') {
                    return { ...empty, finishReason: obj.delta?.stop_reason ?? null, inputTokens: readUsage(provider, obj).totalInputTokens, usage: obj.usage || null };
                }
                if (obj.type === 'message_stop') return { ...empty, done: true };
                return empty;
            }
            case 'google ai':
            case 'vertex ai': {
                if (obj?.error) return { ...empty, error: providerErrorMessage(obj.error) };
                const inputTokens = obj?.usageMetadata ? readUsage(provider, obj).totalInputTokens : null;
                const usage = obj?.usageMetadata || null;
                const cand = obj.candidates && obj.candidates[0];
                if (!cand) {
                    const blockReason = obj?.promptFeedback?.blockReason;
                    return blockReason ? { ...empty, error: `The provider blocked this prompt (${blockReason}).` } : { ...empty, inputTokens, usage };
                }
                const parts = cand.content?.parts;
                return {
                    contentDelta: textOfParts(parts, false),
                    reasoningDelta: textOfParts(parts, true),
                    done: cand.finishReason != null,
                    finishReason: cand.finishReason ?? null,
                    error: null,
                    inputTokens,
                    usage
                };
            }
            default:
                return empty;
        }
    } catch (error) {
        console.error("Failed to parse stream chunk:", error, obj);
        return empty;
    }
}

const CACHE_CONTROL = Object.freeze({ type: 'ephemeral' });
const LONG_CACHE_CONTROL = Object.freeze({ type: 'ephemeral', ttl: '1h' });

// Anthropic takes `system` as a string or as an array of text blocks, and only
// the array form can carry a breakpoint. The stable head becomes its own block
// so the volatile tail that follows it never invalidates the cached prefix.
function buildCacheableSystem(stableText, volatileText, control = CACHE_CONTROL) {
    const blocks = [{ type: 'text', text: stableText, cache_control: control }];
    if (volatileText) blocks.push({ type: 'text', text: volatileText });
    return blocks;
}

// Marking the last history entry turns everything up to it into a reusable
// prefix: the next turn appends to that prefix instead of rewriting it.
function markLastHistoryMessage(messages, control = CACHE_CONTROL) {
    if (!messages.length) return messages;
    const last = messages[messages.length - 1];
    let content;
    if (typeof last.content === 'string') {
        content = [{ type: 'text', text: last.content, cache_control: control }];
    } else if (Array.isArray(last.content) && last.content.length) {
        content = last.content.map((part, index) => index === last.content.length - 1
            ? { ...part, cache_control: control }
            : part);
    } else {
        return messages;
    }
    return [...messages.slice(0, -1), { ...last, content }];
}

async function buildRequest({ apiProfileId, model, systemPrompt = '', chatHistory = [], newPrompt = '', temperature, maxTokens, maxPayloadTokens, payloadLimit = null, payloadBreakdown = null, learnTokenCount = false, manualMode, manualJson, attachedImages, stream = false, jsonMode = false, jsonSchema = null, conversation = null, tools = null, promptCache = null, sessionKey = null, keepSpoilerMarkers = false, onRequest = null }, dependencies = {}) {
    const db = dependencies.database || getDatabase();
    useTokenCalibrationStore(db);
    const resolvePromptVariables = createPromptVariableResolver(db);
    // Spoiler markers only hide text from the reader; the model reads the plain text. Only a
    // caller that rewrites Worldbuild text keeps them, so it can hand them back intact.
    const resolveVariables = keepSpoilerMarkers ? resolvePromptVariables : (text) => stripSpoilerMarkers(resolvePromptVariables(text));

    // A segmented caller hands over the stable head and the volatile tail apart so this layer
    // decides where each belongs. A single systemPrompt is sent unchanged.
    const contextPlacement = promptCache && promptCache.placement === 'turn' ? 'turn' : 'system';
    const stableSystem = promptCache && promptCache.stable != null ? resolveVariables(String(promptCache.stable)) : null;
    const volatileSystem = stableSystem === null ? '' : resolveVariables(String(promptCache.volatile || ''));
    systemPrompt = resolveVariables(systemPrompt);
    newPrompt = resolveVariables(newPrompt);
    if (Array.isArray(conversation)) {
        conversation = conversation.map(entry => (entry.role === 'user'
            ? { ...entry, text: resolveVariables(entry.text) }
            : entry.role === 'tool' && !keepSpoilerMarkers && Array.isArray(entry.results)
                ? { ...entry, results: entry.results.map(result => ({ ...result, content: stripSpoilerMarkers(result.content) })) }
                : entry));
    }

    if (stableSystem !== null) {
        if (contextPlacement === 'turn') {
            // The volatile context moves behind the history and in front of the
            // user's own words, so the history stops being rewritten every turn
            // while the retrieved material still reads ahead of the request.
            systemPrompt = stableSystem;
            newPrompt = volatileSystem.trim()
                ? `${volatileSystem.trim()}\n\n${newPrompt}`
                : newPrompt;
        } else {
            systemPrompt = stableSystem + volatileSystem;
        }
    }

    const apiProfile = db.prepare('SELECT * FROM api_profiles WHERE id = ?').get(apiProfileId);
    if (!apiProfile) {
        throw new Error(`API Profile not found: ${apiProfileId}`);
    }

    const provider = apiProfile.provider.toLowerCase();
    const apiKey = db.decryptApiKey(apiProfile.apiKey);
    const baseUrl = apiProfile.baseUrl;

    let customConfig = {};
    if (apiProfile.customConfig) {
        try {
            const decryptedConfig = db.decryptApiKey(apiProfile.customConfig);
            customConfig = JSON.parse(decryptedConfig);
        } catch (e) {
            console.error("Failed to parse customConfig in sendApiRequest:", e);
        }
    }

    let requestHeaders = {};
    let requestBody = {};
    let endpoint = "";

    const cleanHistory = chatHistory.map(msg => ({
        role: msg.role === 'ai' ? 'assistant' : msg.role,
        content: msg.content
    }));
    const headroomOutputTokens = providerOutputLimit(provider, model, maxTokens, {
        reasoning: customConfig.reasoning,
        learned: isLearnedReasoningModel(apiProfileId, model)
    });
    const protocol = Array.isArray(conversation) ? 'native' : 'text';
    // A caller that sized the request on a resolved limit passes it, so a ratio learned
    // meanwhile cannot make this check disagree with that sizing.
    const limit = payloadLimit || payloadLimitFor(apiProfile, maxPayloadTokens, { model, protocol });

    const cachePlan = planPromptCache({
        provider,
        model,
        baseUrl,
        policy: promptCache?.policy,
        placement: contextPlacement,
        scopeId: promptCache?.scopeId,
        stableText: stableSystem ?? '',
        historyChars: cleanHistory.reduce((total, msg) => total + String(msg.content || '').length, 0),
        historyLength: cleanHistory.length,
        ttl: promptCache?.ttl === '1h' && isLongTtlRefused(apiProfileId, model) ? '5m' : promptCache?.ttl
    });
    // One lifetime for every marker: an hour-long entry may not follow a five-minute one.
    const cacheControl = cachePlan.ttl === '1h' ? LONG_CACHE_CONTROL : CACHE_CONTROL;
    const markedSystem = cachePlan.systemBreakpoint && stableSystem !== null;
    const historyForRequest = cachePlan.historyBreakpoint ? markLastHistoryMessage(cleanHistory, cacheControl) : cleanHistory;

    // Cache markers add no text, so the plain history is what gets measured.
    const measured = {
        systemPrompt,
        chatHistory: Array.isArray(conversation) ? flattenConversation(conversation, tools) : cleanHistory,
        newPrompt,
        attachedImageCount: attachedImages?.length || 0,
        outputTokens: requestedOutputTokens(maxTokens)
    };
    const estimate = assertPayloadWithinLimit({
        ...measured,
        maxPayloadTokens: limit.limit,
        configuredPayloadTokens: limit.configured,
        tokenRatio: limit.ratio,
        limitSource: limit.source,
        breakdown: payloadBreakdown
    }) || estimatePayloadTokens(measured);
    const outputTokens = fitOutputToWindow(headroomOutputTokens, requestedOutputTokens(maxTokens), {
        contextWindow: connectionContextWindow(apiProfile, model),
        inputTokens: estimate.inputTokens,
        tokenRatio: limit.ratio
    });
    // The text as the model reads it: variables filled in, spoiler markers gone, context in its final place.
    onRequest?.({
        systemPrompt,
        chatHistory: measured.chatHistory,
        newPrompt,
        attachedImageCount: measured.attachedImageCount,
        inputTokens: estimate.inputTokens,
        outputTokens
    });
    const tokenSample = learnTokenCount && isMeasurableRequest({ attachedImages, manualMode, manualJson, jsonMode, jsonSchema })
        ? {
            parts: { apiProfileId, model, protocol },
            inputTokens: estimate.inputTokens,
            contextWindow: connectionContextWindow(apiProfile, model),
            outputTokens
        }
        : null;

    switch (provider) {
        case 'openai':
        case 'openrouter':
        case 'local': {
            endpoint = resolveOpenAiCompatibleEndpoint(baseUrl, provider, 'chat');
            requestHeaders = buildOpenAiCompatibleHeaders(apiKey, customConfig.extraHeaders, sessionKey);
            if (provider === 'openrouter') {
                requestHeaders["HTTP-Referer"] = "https://github.com/Kallamo/Kallamo";
                requestHeaders["X-Title"] = "Kallamo";
            }

            let userContent = newPrompt;
            if (attachedImages && attachedImages.length > 0) {
                const isVisionModel = provider === 'openai' || provider === 'openrouter' ||
                    (provider === 'local' && (model.toLowerCase().includes('vision') || model.toLowerCase().includes('llava') || model.toLowerCase().includes('vl')));

                if (isVisionModel) {
                    userContent = [{ type: "text", text: newPrompt }];
                    for (const img of attachedImages) {
                        try {
                            const mimeType = getMimeType(img.path);
                            const base64Data = fs.readFileSync(img.path).toString("base64");
                            userContent.push({
                                type: "image_url",
                                image_url: {
                                    url: `data:${mimeType};base64,${base64Data}`
                                }
                            });
                        } catch (err) {
                            console.error(`Failed to read/encode image ${img.name}:`, err);
                        }
                    }
                } else {
                    const imageNames = attachedImages.map(img => img.name).join(', ');
                    userContent = `${newPrompt}\n\n[Attached Image(s): ${imageNames}]`;
                }
            }

            requestBody = {
                model: model,
                messages: [
                    {
                        role: "system",
                        // OpenRouter forwards these parts to Anthropic-backed models;
                        // every other OpenAI-compatible endpoint reads a plain string.
                        content: markedSystem && cachePlan.style === 'openai-parts'
                            ? buildCacheableSystem(stableSystem, contextPlacement === 'system' ? volatileSystem : '', cacheControl)
                            : systemPrompt
                    },
                    ...historyForRequest,
                    { role: "user", content: userContent }
                ],
                stream: false
            };
            // Reasoning models accept only their default temperature and reject the
            // request otherwise. Manual JSON can still set one explicitly.
            if (!needsMaxCompletionTokens(model)) requestBody.temperature = temperature ?? 0.7;
            // Local servers turn a schema into a grammar, so the reply cannot leave its shape. Plain
            // json_object is not accepted by all of them, so a local request without a schema asks for none.
            if (jsonMode && (provider !== 'local' || jsonSchema)) requestBody.response_format = openAiResponseFormat(jsonSchema);
            if (needsMaxCompletionTokens(model)) {
                requestBody.max_completion_tokens = outputTokens;
            } else {
                requestBody.max_tokens = outputTokens;
            }
            if (provider === 'local' && !jsonMode) requestBody.stop = LOCAL_STOP_SEQUENCES;
            break;
        }

        case 'anthropic': {
            endpoint = baseUrl || "https://api.anthropic.com/v1/messages";
            requestHeaders = {
                "Content-Type": "application/json",
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01"
            };

            let userContent = newPrompt;
            if (attachedImages && attachedImages.length > 0) {
                userContent = [{ type: "text", text: newPrompt }];
                for (const img of attachedImages) {
                    try {
                        const mimeType = getMimeType(img.path);
                        const base64Data = fs.readFileSync(img.path).toString("base64");
                        userContent.push({
                            type: "image",
                            source: {
                                type: "base64",
                                media_type: mimeType,
                                data: base64Data
                            }
                        });
                    } catch (err) {
                        console.error(`Failed to read/encode image ${img.name}:`, err);
                    }
                }
            }

            requestBody = {
                model: model,
                system: markedSystem
                    ? buildCacheableSystem(stableSystem, contextPlacement === 'system' ? volatileSystem : '', cacheControl)
                    : systemPrompt,
                messages: [...historyForRequest, { role: "user", content: userContent }],
                max_tokens: outputTokens,
                stream: false
            };
            if (!claudeRejectsSampling(model)) requestBody.temperature = temperature ?? 0.7;
            if (jsonMode && jsonSchema) {
                requestBody.output_config = { format: { type: 'json_schema', schema: claudeCompatibleSchema(jsonSchema) } };
            }
            break;
        }

        case 'google ai': {
            endpoint = baseUrl || `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
            requestHeaders = {
                "Content-Type": "application/json"
            };

            const geminiParts = [{ text: newPrompt }];
            if (attachedImages && attachedImages.length > 0) {
                for (const img of attachedImages) {
                    try {
                        const mimeType = getMimeType(img.path);
                        const base64Data = fs.readFileSync(img.path).toString("base64");
                        geminiParts.push({
                            inlineData: {
                                mimeType: mimeType,
                                data: base64Data
                            }
                        });
                    } catch (err) {
                        console.error(`Failed to read/encode image ${img.name}:`, err);
                    }
                }
            }

            const geminiContents = cleanHistory.map(msg => ({
                role: msg.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: msg.content }]
            }));

            geminiContents.push({
                role: "user",
                parts: geminiParts
            });

            requestBody = {
                system_instruction: {
                    parts: [{ text: systemPrompt }]
                },
                contents: geminiContents,
                generationConfig: {
                    temperature: temperature ?? 0.7,
                    maxOutputTokens: outputTokens,
                    ...(jsonMode ? geminiJsonConfig(jsonSchema) : {})
                }
            };
            break;
        }

        case 'vertex ai': {
            const gcpRegion = customConfig.gcpRegion || 'us-central1';
            const gcpProjectId = customConfig.gcpProjectId;
            endpoint = `https://${gcpRegion}-aiplatform.googleapis.com/v1/projects/${gcpProjectId}/locations/${gcpRegion}/publishers/google/models/${model}:generateContent`;

            const gcpToken = await getGcpAccessToken(customConfig.gcpServiceAccount);
            requestHeaders = {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${gcpToken}`
            };

            const vertexParts = [{ text: newPrompt }];
            if (attachedImages && attachedImages.length > 0) {
                for (const img of attachedImages) {
                    try {
                        const mimeType = getMimeType(img.path);
                        const base64Data = fs.readFileSync(img.path).toString("base64");
                        vertexParts.push({
                            inlineData: {
                                mimeType: mimeType,
                                data: base64Data
                            }
                        });
                    } catch (err) {
                        console.error(`Failed to read/encode image ${img.name}:`, err);
                    }
                }
            }

            const vertexContents = cleanHistory.map(msg => ({
                role: msg.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: msg.content }]
            }));

            vertexContents.push({
                role: "user",
                parts: vertexParts
            });

            requestBody = {
                system_instruction: {
                    parts: [{ text: systemPrompt }]
                },
                contents: vertexContents,
                generationConfig: {
                    temperature: temperature ?? 0.7,
                    maxOutputTokens: outputTokens,
                    ...(jsonMode ? geminiJsonConfig(jsonSchema) : {})
                }
            };
            break;
        }

        case 'aws bedrock': {
            const awsRegion = customConfig.awsRegion || 'us-east-1';
            // AWS encodes the received path once, so the canonical URI is encoded once and the URL stays raw.
            // Encoding both breaks the signature.
            endpoint = `https://bedrock-runtime.${awsRegion}.amazonaws.com/model/${model}/invoke`;
            requestHeaders = {
                "Content-Type": "application/json",
                "host": `bedrock-runtime.${awsRegion}.amazonaws.com`
            };

            const format = bedrockFormat(model);
            if (format === 'anthropic') {
                let bedrockMessages = [...historyForRequest];
                let userContent = newPrompt;
                if (attachedImages && attachedImages.length > 0) {
                    userContent = [{ type: "text", text: newPrompt }];
                    for (const img of attachedImages) {
                        try {
                            const mimeType = getMimeType(img.path);
                            const base64Data = fs.readFileSync(img.path).toString("base64");
                            userContent.push({
                                type: "image",
                                source: {
                                    type: "base64",
                                    media_type: mimeType,
                                    data: base64Data
                                }
                            });
                        } catch (err) {
                            console.error(`Failed to read/encode image ${img.name}:`, err);
                        }
                    }
                }
                bedrockMessages.push({ role: "user", content: userContent });

                requestBody = {
                    anthropic_version: "bedrock-2023-05-31",
                    max_tokens: outputTokens,
                    system: markedSystem
                        ? buildCacheableSystem(stableSystem, contextPlacement === 'system' ? volatileSystem : '', cacheControl)
                        : systemPrompt,
                    messages: bedrockMessages
                };
                if (!claudeRejectsSampling(model)) requestBody.temperature = temperature ?? 0.7;
                requestBody = applyBedrockStructuredOutput(requestBody, jsonSchema);
            } else if (format === 'openai') {
                let userContent = newPrompt;
                if (attachedImages && attachedImages.length > 0) {
                    const imageNames = attachedImages.map(img => img.name).join(', ');
                    userContent = `${newPrompt}

[Attached Image(s): ${imageNames}]`;
                }
                requestBody = {
                    messages: [
                        { role: "system", content: systemPrompt },
                        ...historyForRequest,
                        { role: "user", content: userContent }
                    ],
                    max_tokens: outputTokens,
                    temperature: temperature ?? 0.7
                };
            } else if (format === 'llama') {
                let bedrockPrompt = newPrompt;
                if (attachedImages && attachedImages.length > 0) {
                    const imageNames = attachedImages.map(img => img.name).join(', ');
                    bedrockPrompt = `${newPrompt}\n\n[Attached Image(s): ${imageNames}]`;
                }

                let compiledPrompt = "";
                if (systemPrompt) {
                    compiledPrompt += `<|begin_of_text|><|start_header_id|>system<|end_header_id|>\n\n${systemPrompt}<|eot_id|>\n`;
                } else {
                    compiledPrompt += `<|begin_of_text|>`;
                }
                for (const msg of cleanHistory) {
                    const roleName = msg.role === 'assistant' ? 'assistant' : 'user';
                    compiledPrompt += `<|start_header_id|>${roleName}<|end_header_id|>\n\n${msg.content}<|eot_id|>\n`;
                }
                compiledPrompt += `<|start_header_id|>user<|end_header_id|>\n\n${bedrockPrompt}<|eot_id|>\n<|start_header_id|>assistant<|end_header_id|>\n\n`;

                requestBody = {
                    prompt: compiledPrompt,
                    max_gen_len: outputTokens,
                    temperature: temperature ?? 0.7
                };
            } else {
                let bedrockPrompt = newPrompt;
                if (attachedImages && attachedImages.length > 0) {
                    const imageNames = attachedImages.map(img => img.name).join(', ');
                    bedrockPrompt = `${newPrompt}\n\n[Attached Image(s): ${imageNames}]`;
                }

                requestBody = {
                    prompt: bedrockPrompt,
                    max_tokens: outputTokens,
                    temperature: temperature ?? 0.7
                };
            }
            break;
        }

        default:
            throw new Error(`The provider '${provider}' is not supported yet.`);
    }

    if (Array.isArray(conversation)) {
        requestBody = applyConversation(requestBody, provider, model, { systemPrompt, conversation, tools });
    }
    // Marking the end of the request lets a growing transcript be read back from cache each turn.
    // A final turn marks where the previous turn ended instead: it reads that prefix and writes none.
    if (cachePlan.transcriptBreakpoint) {
        const fromEnd = promptCache?.final ? 3 : 1;
        requestBody = cachePlan.style === 'bedrock' || cachePlan.style === 'openai-parts' || fromEnd > 1
            ? applyCacheBreakpoint(requestBody, provider, model, fromEnd)
            : { ...requestBody, cache_control: CACHE_CONTROL };
    }

    // Bedrock has no text SSE; streaming falls back before reaching here.
    if (stream) {
        if (provider === 'google ai' || provider === 'vertex ai') {
            endpoint = endpoint.replace(':generateContent', ':streamGenerateContent');
            endpoint += endpoint.includes('?') ? '&alt=sse' : '?alt=sse';
        } else if (provider !== 'aws bedrock') {
            requestBody.stream = true;
            // OpenAI streams usage only on request; compatible servers behind a custom URL may reject the field.
            if (provider === 'openai' && isOfficialOpenAiEndpoint(endpoint)) {
                requestBody.stream_options = { include_usage: true };
            }
        }
    }
    // Hashed, so no workspace id leaves the app. Only the official endpoints get it, since a
    // compatible server or proxy may reject it; why it helps is in docs/prompt-cache.md.
    if (promptCache?.scopeId && isOfficialCacheKeyEndpoint(provider, endpoint)) {
        requestBody.prompt_cache_key = `kallamo-${crypto.createHash('sha256').update(String(promptCache.scopeId)).digest('hex').slice(0, 32)}`;
    }

    if (manualMode && manualJson) {
        try {
            const manualParams = JSON.parse(manualJson);
            requestBody = { ...requestBody, ...manualParams };
            // A null value in the Manual JSON deletes the key, so users can drop
            // a param entirely (e.g. remove max_tokens for gpt-5 style models).
            for (const key of Object.keys(manualParams)) {
                if (manualParams[key] === null) delete requestBody[key];
            }
            console.log("Manual JSON payload injected successfully.");
        } catch (err) {
            console.error("Failed to parse Manual JSON payload. Falling back to default parameters.", err);
        }
    }

    let requestBodyPayload = JSON.stringify(requestBody);

    if (provider === 'aws bedrock') {
        const awsRegion = customConfig.awsRegion || 'us-east-1';
        awsSignV4({
            accessKeyId: customConfig.awsAccessKeyId,
            secretAccessKey: customConfig.awsSecretAccessKey,
            region: awsRegion,
            service: "bedrock",
            method: "POST",
            path: `/model/${encodeURIComponent(model)}/invoke`,
            headers: requestHeaders,
            body: requestBodyPayload
        });
    }

    // Whether a reply spent on reasoning may be retried with the headroom it did not get.
    const reasoningRetry = ['openrouter', 'local'].includes(provider) && (customConfig.reasoning || 'auto') === 'auto'
        && headroomOutputTokens === requestedOutputTokens(maxTokens);
    return { endpoint, requestHeaders, requestBodyPayload, provider, tokenSample, payloadLimit: limit, cachePlan, reasoningRetry };
}

function geminiJsonConfig(jsonSchema) {
    const responseSchema = jsonSchema ? geminiResponseSchema(jsonSchema) : null;
    return { responseMimeType: 'application/json', ...(responseSchema ? { responseSchema } : {}) };
}

// Response schemas a provider refused during this session, so they are not offered to it again.
const refusedSchemas = new Set();

function schemaRefusalKey(params) {
    return `${params.apiProfileId}\u0000${params.model}\u0000${JSON.stringify(params.jsonSchema)}`;
}

function isOfficialOpenAiEndpoint(endpoint) {
    try {
        return new URL(endpoint).hostname === 'api.openai.com';
    } catch {
        return false;
    }
}

function isOfficialCacheKeyEndpoint(provider, endpoint) {
    if (provider === 'openai') return isOfficialOpenAiEndpoint(endpoint);
    if (provider !== 'openrouter') return false;
    try {
        return new URL(endpoint).hostname === 'openrouter.ai';
    } catch {
        return false;
    }
}

async function sendApiRequest(params, dependencies = {}) {
    if (params.jsonSchema && refusedSchemas.has(schemaRefusalKey(params))) {
        params.onStructuredFallback?.({ remembered: true });
        params = { ...params, jsonSchema: null };
    }
    const { endpoint, requestHeaders, requestBodyPayload, provider, tokenSample, cachePlan, reasoningRetry } = await buildRequest(params, dependencies);
    const { abortSignal } = params;

    try {
        const response = await undiciFetch(endpoint, {
            method: "POST",
            headers: requestHeaders,
            body: requestBodyPayload,
            signal: abortSignal,
            dispatcher: generationDispatcher()
        });

        if (!response.ok) {
            const error = new Error(await readHttpErrorMessage(response));
            error.status = response.status;
            throw error;
        }

        const data = await response.json();
        const metadata = getResponseMetadata(data, provider);
        // A model unknown by name that ran out of room while still reasoning is retried once with the
        // headroom, which it keeps for the rest of the session.
        if (reasoningRetry && metadata.truncated && spentOnReasoning(data)) {
            console.warn(`[LLM] ${params.model} spent its whole reply on reasoning; retrying with reasoning headroom.`);
            learnReasoningModel(params.apiProfileId, params.model);
            params.onReasoningRetry?.({ model: params.model });
            return sendApiRequest(params, dependencies);
        }
        let content = parseResponse(data, provider, Boolean(params.jsonMode));
        if (provider === 'local' && !params.jsonMode) content = cutReplyAtTurnMarker(content);
        const learnedTokenRatio = learnFromReportedTokens(tokenSample, readUsage(provider, data).totalInputTokens);
        // A scope that keeps paying the write surcharge without reading it back is put on cooldown.
        if (params.promptCache?.scopeId) {
            recordCacheOutcome(params.promptCache.scopeId, {
                cacheReadTokens: metadata.cacheReadTokens,
                cacheWriteTokens: metadata.cacheWriteTokens,
                marked: Boolean(cachePlan?.systemBreakpoint || cachePlan?.historyBreakpoint)
            });
        }
        params.onUsage?.({ ...metadata, cacheMode: cacheModeFor(provider, params.model) });
        if (!params.includeResponseMetadata) return content;
        return { content, ...metadata, learnedTokenRatio };

    } catch (error) {
        // A provider or model that does not take the hour-long lifetime gets five minutes from now on.
        if (error.status === 400 && cachePlan?.ttl === '1h') {
            console.warn('[LLM] The provider refused the hour-long cache; retrying with five minutes:', error.message);
            markLongTtlRefused(params.apiProfileId, params.model);
            return sendApiRequest(params, dependencies);
        }
        // Providers word a refused schema differently, so any 400 on a request that carried one is
        // retried without it. A local server may fail the grammar it builds from the schema with a 500
        // instead. The refusal is remembered only once that retry succeeds.
        const refusedSchema = error.status === 400 || (provider === 'local' && error.status >= 500);
        if (refusedSchema && params.jsonSchema) {
            console.warn('[LLM] The provider refused the response schema; retrying without it:', error.message);
            const result = await sendApiRequest({ ...params, jsonSchema: null }, dependencies);
            refusedSchemas.add(schemaRefusalKey(params));
            params.onStructuredFallback?.({ remembered: false, reason: error.message });
            return result;
        }
        const failure = describeConnectionFailure(error);
        console.error("API Request Failed:", failure);
        throw failure;
    }
}

// undici words every dropped or refused connection as "fetch failed" (or "terminated" mid-body);
// the reason is only on its cause, so it is carried into the message and marked as a network failure.
function describeConnectionFailure(error) {
    if (!(error instanceof TypeError) || !/^(fetch failed|terminated)$/.test(String(error.message))) return error;
    const cause = error.cause;
    const detail = cause ? [cause.code, cause.message].filter(Boolean).join(': ') : '';
    const failure = new Error(detail ? `${error.message} (${detail})` : error.message, cause ? { cause } : undefined);
    failure.network = true;
    return failure;
}

function isConnectionFailure(error) {
    return Boolean(error?.network);
}

// Returns provider-reported usage, so the effect of caching is read, never assumed.
async function sendAgentRequest(params, dependencies = {}) {
    const { endpoint, requestHeaders, requestBodyPayload, provider, tokenSample } = await buildRequest(params, dependencies);
    let response;
    let data;
    try {
        response = await undiciFetch(endpoint, {
            method: "POST",
            headers: requestHeaders,
            body: requestBodyPayload,
            signal: params.abortSignal,
            dispatcher: generationDispatcher()
        });
        if (!response.ok) {
            const error = new Error(await readHttpErrorMessage(response));
            error.status = response.status;
            throw error;
        }
        data = await response.json();
    } catch (error) {
        throw describeConnectionFailure(error);
    }
    const content = parseResponse(data, provider);
    const usage = readUsage(provider, data);
    params.onUsage?.({ ...getResponseMetadata(data, provider), cacheMode: cacheModeFor(provider, params.model) });
    return {
        content,
        ...readToolReply(provider, data),
        usage,
        learnedTokenRatio: learnFromReportedTokens(tokenSample, usage.totalInputTokens),
        ...getResponseMetadata(data, provider),
        provider
    };
}

function nativeToolSupport({ apiProfileId, model }, dependencies = {}) {
    const apiProfile = loadApiProfile(apiProfileId, dependencies);
    return Boolean(apiProfile) && supportsNativeTools(apiProfile.provider, model);
}

async function getEmbeddings(text, apiProfileId, modelName) {
    const db = getDatabase();
    if (!apiProfileId) {
        throw new Error("No API Profile selected for external embeddings.");
    }

    const apiProfile = db.prepare('SELECT * FROM api_profiles WHERE id = ?').get(apiProfileId);
    if (!apiProfile) {
        throw new Error(`API Profile not found: ${apiProfileId}`);
    }

    const provider = apiProfile.provider.toLowerCase();
    const apiKey = db.decryptApiKey(apiProfile.apiKey);
    const baseUrl = apiProfile.baseUrl;

    let endpoint = "";
    let requestHeaders = {};
    let requestBody = {};

    switch (provider) {
        case 'openai':
        case 'openrouter':
        case 'local':
            endpoint = resolveOpenAiCompatibleEndpoint(baseUrl, provider, 'embeddings');
            requestHeaders = buildOpenAiCompatibleHeaders(apiKey, readCustomConfig(apiProfile).extraHeaders);
            requestBody = {
                input: text,
                model: modelName || "text-embedding-3-small"
            };
            break;

        case 'google ai':
            const model = modelName || "text-embedding-004";
            endpoint = baseUrl || `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${apiKey}`;
            requestHeaders = {
                "Content-Type": "application/json"
            };
            requestBody = {
                content: {
                    parts: [{ text: text }]
                }
            };
            break;

        case 'anthropic':
            throw new Error("Anthropic does not offer a native embeddings API. Please use OpenAI, Google AI, or another provider for embeddings.");

        default:
            throw new Error(`The provider '${provider}' is not supported for vector embeddings.`);
    }

    try {
        const response = await fetch(endpoint, {
            method: "POST",
            headers: requestHeaders,
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            throw new Error(await readHttpErrorMessage(response));
        }

        const data = await response.json();

        if (provider === 'google ai') {
            if (data.embedding && data.embedding.values) {
                return data.embedding.values;
            }
            throw new Error("Invalid Gemini embedding response format");
        } else {
            if (data.data && data.data[0] && data.data[0].embedding) {
                return data.data[0].embedding;
            }
            throw new Error("Invalid OpenAI embedding response format");
        }
    } catch (error) {
        console.error("External Embedding API Request Failed:", error);
        throw error;
    }
}

module.exports = {
    sendApiRequest,
    sendAgentRequest,
    describeConnectionFailure,
    isConnectionFailure,
    nativeToolSupport,
    getEmbeddings,
    buildRequest,
    parseResponse,
    parseStreamChunk,
    providerOutputLimit,
    fitOutputToWindow,
    requestedOutputTokens,
    getReservedOutputTokens,
    payloadLimitFor,
    resolvePayloadLimit,
    learnFromReportedTokens,
    createPromptVariableResolver,
    needsMaxCompletionTokens,
    claudeRejectsSampling,
    isGeminiThinkingModel,
    REASONING_OUTPUT_HEADROOM,
    generationDispatcher,
    buildOpenAiCompatibleHeaders,
    readHttpErrorMessage,
    resolveEndpoint,
    resolveOpenAiCompatibleEndpoint
};
