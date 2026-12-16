export function parseMessageContent(content) {
  if (!content) return { thinking: '', response: '' };

  const thinkingRegex = /<(think(?:ing)?|reasoning)>([\s\S]*?)<\/\1>/i;
  const match = thinkingRegex.exec(content);
  if (match) {
    return {
      thinking: match[2].trim(),
      response: content.replace(thinkingRegex, '').trim()
    };
  }

  // A chat template that opens the block itself leaves the model writing only the closing tag.
  const openedByTemplate = /^((?:(?!<(?:think(?:ing)?|reasoning)>)[\s\S])*?)<\/(?:think(?:ing)?|reasoning)>/i.exec(content);
  if (openedByTemplate) {
    return {
      thinking: openedByTemplate[1].trim(),
      response: content.slice(openedByTemplate[0].length).trim()
    };
  }

  const partialMatch = content.match(/<(?:think(?:ing)?|reasoning)>/i);
  if (partialMatch) {
    const [before = '', thinking = ''] = content.split(partialMatch[0]);
    return { thinking: thinking.trim(), response: before.trim() };
  }

  return { thinking: '', response: content };
}

// What a message costs in the conversation the model reads: reasoning is shown, never sent.
export function estimateMessageTokens(content) {
  return Math.ceil(parseMessageContent(String(content || '')).response.length / 4);
}
