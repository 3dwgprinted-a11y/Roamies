// The local beta is deliberately chat-only. Never send desktop screenshots, tools, or chat to a cloud fallback.
// The adapter implements the events and message interface consumed by the existing Roamies reply/voice pipeline.
const messageText = content => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(p => p.type === 'text').map(p => p.text).join('\n') : '';
export function localMessages(prior, context, system) {
  const budget = Math.max(512, (context - Math.min(1024, Math.floor(context / 4))) * 2);
  const messages = [];
  let count = system.length;
  for (const m of [...prior].reverse()) {
    if (!['user', 'assistant'].includes(m.role)) continue;
    const content = messageText(m.content).trim();
    if (!content) continue;
    if (count + content.length > budget && messages.length) break;
    const fitted = content.slice(0, Math.max(128, budget - count));
    messages.unshift({ role: m.role, content: fitted });
    count += fitted.length;
  }
  while (messages[0]?.role === 'assistant') messages.shift();
  // Some GGUF templates require strict alternation; collapse adjacent same-role messages.
  const merged = [];
  for (const m of messages) {
    if (merged.at(-1)?.role === m.role) merged.at(-1).content += '\n' + m.content;
    else merged.push(m);
  }
  return [{ role: 'system', content: system }, ...merged];
}

export class ManagedChat {
  constructor({ baseUrl, key, alias, context, prior = [], fetcher = fetch }) {
    Object.assign(this, { baseUrl, key, alias, context, messages: [...prior], fetcher });
  }
  getMessages() { return this.messages; }
  setSignal(signal) { this.signal = signal; }
  async *prompt(content) {
    const text = messageText(content);
    this.messages.push({ role: 'user', content: text });
    const system = 'You are JustGPT, a helpful local chat assistant. Answer directly and honestly. You have no desktop, file or tool access in this mode.';
    const res = await this.fetcher(this.baseUrl + '/chat/completions', {
      method: 'POST', signal: this.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.key },
      body: JSON.stringify({ model: this.alias, messages: localMessages(this.messages, this.context, system), max_tokens: Math.min(1024, Math.floor(this.context / 4)), chat_template_kwargs: { enable_thinking: false }, stream: true, stream_options: { include_usage: true } }),
    });
    if (!res.ok || !res.body) throw Error('Local model could not answer (HTTP ' + res.status + ').');
    let pending = '', answer = '', usage = {}, done = false;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split(/\r?\n/); pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') { done = true; break; }
          if (!data) continue;
          const event = JSON.parse(data);
          if (event.error) throw Error(event.error.message ?? 'Local inference failed.');
          if (event.usage) usage = { inputTokens: event.usage.prompt_tokens ?? 0, outputTokens: event.usage.completion_tokens ?? 0, reasoningTokens: event.usage.completion_tokens_details?.reasoning_tokens ?? null };
          const delta = event.choices?.[0]?.delta;
          if (delta?.reasoning_content) yield { type: 'thinking_delta', text: delta.reasoning_content };
          if (delta?.content) { answer += delta.content; yield { type: 'text_delta', text: delta.content }; }
        }
        if (done) break;
      }
      if (!done) throw Error('Local response ended before completion.');
      if (!answer.trim()) throw Error('The model returned no text. Try another instruct GGUF or increase context.');
      this.messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'stop' });
      yield { type: 'turn_end', stopReason: 'stop', usage };
    } catch (e) {
      if (answer) this.messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }], stopReason: 'aborted' });
      throw e;
    }
  }
}
