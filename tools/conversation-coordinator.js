export class ConversationCoordinator {
    constructor({ shouldReply, generate, deliver, onError, selectTarget = batch => batch.at(-1),
        quietMs = 1200, maxWaitMs = 4000, observeMs = 10000,
        maxBatchMessages = 32, maxConversations = 64 }) {
        Object.assign(this, { shouldReply, generate, deliver, onError, selectTarget, quietMs, maxWaitMs, observeMs,
            maxBatchMessages, maxConversations });
        this.states = new Map();
        this.accepting = true;
    }

    has(key) { return this.states.has(key); }

    suppress(key) {
        const state = this.states.get(key);
        if (state) {
            state.suppressed = true;
            state.pending.length = 0;
        }
    }

    submit(key, message, { invited = false } = {}) {
        if (!this.accepting) return false;
        let state = this.states.get(key);
        if (!state) {
            if (this.states.size >= this.maxConversations) return false;
            state = { pending: [], suppressed: false, invited: false, firstAt: Date.now(), lastAt: Date.now() };
            this.states.set(key, state);
        }
        if (state.pending.length >= this.maxBatchMessages) return false;
        if (!state.pending.length) { state.firstAt = Date.now(); state.invited = false; }
        state.lastAt = Date.now();
        if (invited) { state.suppressed = false; state.invited = true; }
        state.pending.push(message);
        state.wake?.();
        if (!state.work) {
            state.work = Promise.resolve().then(() => this.process(state)).catch(error => this.onError(error, message))
                .finally(() => this.states.delete(key));
        }
        return true;
    }

    async waitForBatch(state) {
        while (this.accepting && state.pending.length < this.maxBatchMessages) {
            const readyAt = state.invited
                ? Math.min(state.lastAt + this.quietMs, state.firstAt + this.maxWaitMs)
                : state.firstAt + this.observeMs;
            const remaining = readyAt - Date.now();
            if (remaining <= 0) break;
            await new Promise(resolve => {
                const timer = setTimeout(done, remaining);
                function done() { clearTimeout(timer); state.wake = null; resolve(); }
                state.wake = done;
            });
        }
        return state.pending.splice(0);
    }

    async process(state) {
        while (state.pending.length) {
            let batch = await this.waitForBatch(state);
            let target = this.selectTarget(batch);
            try {
                if (target == null || state.suppressed) continue;
                const decision = await this.shouldReply(batch, target);
                if (!decision) continue;
                if (decision.target) {
                    if (!batch.includes(decision.target)) throw new Error('Reply target must belong to the current batch');
                    target = decision.target;
                }
                let answer = await this.generate(batch, target, decision);
                if (state.suppressed) continue;
                // Deliver the completed answer immediately; follow-ups form the next batch.
                if (!state.suppressed) await this.deliver(target, answer);
            } catch (error) {
                await this.onError(error, target);
            }
        }
    }

    async close() {
        this.accepting = false;
        for (const state of this.states.values()) state.wake?.();
        await Promise.allSettled([...this.states.values()].map(state => state.work));
    }
}
