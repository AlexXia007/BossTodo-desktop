// The server decides which reminder is delivered; local scheduling only covers offline gaps.
class CloudReminderInbox {
  constructor({ cloud, getRepository, scheduler, runExclusive, intervalMs = 5000 }) {
    Object.assign(this,{cloud,getRepository,scheduler,runExclusive,intervalMs});
    this.ready=false;
    this.checking=false;
    this.identity=null;
    this.timer=null;
    this.running=null;
    this.stopped=true;
  }

  isAuthoritative() { return (this.ready || this.checking) && this.cloud.getNetworkOnline() !== false; }

  resetAuthority() { this.identity=null; this.ready=false; this.checking=true; }

  start() {
    this.stopped=false;
    this.checking=true;
    const tick=async()=>{
      if(this.stopped)return;
      this.running=this.poll().catch(async error=>{
        this.ready=false;this.checking=false;
        if(['AUTH_INVALID','SESSION_REVOKED','AGENT_UNAUTHORIZED'].includes(error.code))await this.getRepository().sync.blockReminderDelivery();
        await this.scheduler.refresh();
      }).catch(()=>{this.ready=false;}).finally(()=>{this.checking=false;this.running=null;});
      await this.running;
      if(!this.stopped){this.timer=setTimeout(tick,this.intervalMs);this.timer.unref?.();}
    };
    return tick();
  }

  async poll() {
    const id=this.cloud.profiles.state.activeId;
    const repository=this.getRepository();
    const binding=await repository.sync.binding();
    if(!binding || !this.cloud.sessions.has(id) || !this.cloud.getNetworkOnline()){
      this.ready=false;this.checking=false;this.identity=null;await this.scheduler.refresh();return;
    }
    const identity=JSON.stringify([id,binding.space_id,binding.device_id]);
    const current=()=>!this.stopped && this.cloud.profiles.state.activeId===id && this.getRepository()===repository;
    const base=`/v1/spaces/${encodeURIComponent(binding.space_id)}`;
    const request=(route,body)=>this.cloud.accountRequest(id,`${base}${route}`,{
      headers:{'X-Device-Id':binding.device_id,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})
    });
    if(this.identity!==identity){
      this.ready=false;
      const capabilities=await this.cloud.accountRequest(id,'/v1/capabilities');
      if(!capabilities.capabilities?.includes('cloud-reminder-delivery-v1')){
        this.ready=false;this.checking=false;await this.scheduler.refresh();return;
      }
      await request('/push-subscriptions',{channel:'desktop-inbox',targetKey:binding.device_id});
      if(!current())return;this.identity=identity;
    }
    const result=await request('/push-deliveries?state=delivered');
    if(!current())return;
    this.ready=true;
    if(result.deliveries?.length)await this.cloud.engine?.syncOnce();
    if(!current())return;
    for(const delivery of result.deliveries || []){
      if(!current())return;
      await this.runExclusive(async()=>{
        const reminder=await repository.getReminder(delivery.reminderId);
        if(!reminder || Date.parse(reminder.remindAt)!==Date.parse(delivery.reminder.remindAt))return;
        if(reminder.status==='scheduled'){
          const raw=(await repository.listScheduledReminders()).find(r=>r.id===delivery.reminderId);
          if(raw)await this.scheduler.fire(raw,{cloud:true});
        }
        const after=await repository.getReminder(delivery.reminderId);
        if(!current() || !['fired','resolved'].includes(after?.status))return;
        await request(`/push-deliveries/${encodeURIComponent(delivery.deliveryId)}/actions`,{
          action:'acknowledge',idempotencyKey:`desktop_ack_${delivery.deliveryId}_${Date.parse(delivery.reminder.remindAt)}`
        });
      });
    }
    await this.scheduler.refresh();
  }

  async stop() {
    this.stopped=true;this.ready=false;this.checking=false;clearTimeout(this.timer);await this.running;
  }
}
module.exports=CloudReminderInbox;
