export type DeliveryStatus = 'idle' | 'sending' | 'sent' | 'failed' | 'unknown' | 'unsupported';
export type SendResult = { isError?: boolean };
export type MessageSender = (text: string) => Promise<SendResult>;

// A transport timeout is not proof of rejection. Never retry an unknown send.
export class ScenarioDelivery {
  status: DeliveryStatus = 'idle';
  private pending = false;
  constructor(private sender?: MessageSender, private timeoutMs = 15000) {}
  async send(text: string): Promise<DeliveryStatus> {
    if (this.pending || this.status === 'unknown') return this.status;
    if (!this.sender) return this.status = 'unsupported';
    this.pending = true;
    this.status = 'sending';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        this.sender(text).then(result => result.isError ? 'failed' as const : 'sent' as const),
        new Promise<'unknown'>(resolve => { timer = setTimeout(() => resolve('unknown'), this.timeoutMs); }),
      ]);
      return this.status = outcome;
    } catch {
      return this.status = 'unknown';
    } finally {
      clearTimeout(timer);
      this.pending = false;
    }
  }
}
