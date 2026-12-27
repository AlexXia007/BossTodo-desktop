import { App, applyHostStyleVariables, applyDocumentTheme } from '@modelcontextprotocol/ext-apps';
import { OpenAIExtensions } from '@openai/mcp-extensions/app';
import type { MessageSender } from './delivery.ts';

export type HomeLinks = Partial<Record<'help' | 'privacy' | 'terms' | 'support', string>>;
export type HomeHost = { sender?: MessageSender; close: () => Promise<void> };
export type HostUpdates = { locale: (locale: string) => void; links: (links: HomeLinks) => void };

export function validLinks(value: unknown): HomeLinks {
  const result: HomeLinks = {};
  if (!value || typeof value !== 'object') return result;
  for (const key of ['help', 'privacy', 'terms', 'support'] as const) {
    const candidate = (value as Record<string, unknown>)[key];
    if (typeof candidate !== 'string') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' && !url.username && !url.password) result[key] = url.href;
    } catch { /* An invalid footer destination must never become a clickable URL. */ }
  }
  return result;
}

export async function connectHost(updates: HostUpdates): Promise<HomeHost> {
  if (window.parent === window) return { close: async () => {} };
  const app = new App({ name: 'BossTodo', version: '0.1.0' }, {}, { strict: true });
  const extension = new OpenAIExtensions(app);
  const receiveContext = (context: ReturnType<App['getHostContext']>) => {
    if (!context) return;
    if (context.locale) updates.locale(context.locale);
    if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
    if (context.theme) applyDocumentTheme(context.theme);
  };
  app.onhostcontextchanged = context => receiveContext(context);
  app.ontoolresult = result => {
    const data = result.structuredContent as { links?: unknown } | undefined;
    updates.links(validLinks(data?.links));
  };
  try {
    await app.connect();
    receiveContext(app.getHostContext());
    const sender: MessageSender | undefined = extension.message
      ? text => extension.message!.send({ role: 'user', content: [{ type: 'text', text }], _meta: { 'openai/message': { target: 'active', send: true } } })
      : app.getHostCapabilities()?.message?.text
        ? text => app.sendMessage({ role: 'user', content: [{ type: 'text', text }] })
        : undefined;
    return { sender, close: () => app.close() };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}
