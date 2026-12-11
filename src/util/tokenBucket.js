/*
    Rust+ request budget (token bucket), refilled from the clock.

    The Rust+ server allows a player about 24 requests in a burst and 3 more per second. The bot
    keeps its own copy of that budget so it never asks faster than the server allows.

    The budget used to be refilled by a separate 1-second timer. When that timer was stopped (on a
    disconnect) while something kept asking, the budget stayed at zero for good. Here the refill
    is worked out from the time that passed since the last look, so it cannot get stuck.

    Background work (polling) leaves a reserve for user actions such as switch presses: it only
    takes a token when the budget stays above that reserve.
*/

const LIMIT = 24;               /* Per player */
const REPLENISH_PER_SEC = 3;    /* Per second */
const USER_RESERVE = 6;         /* Tokens polling leaves free for user actions */

class TokenBucket {
    constructor({ limit = LIMIT, perSecond = REPLENISH_PER_SEC, reserve = USER_RESERVE, now = Date.now } = {}) {
        this.limit = limit;
        this.perSecond = perSecond;
        this.reserve = reserve;
        this.now = now;
        this.tokens = limit;
        this.updatedAt = now();
    }

    refill() {
        const t = this.now();
        const elapsed = Math.max(0, t - this.updatedAt) / 1000;
        this.updatedAt = t;
        this.tokens = Math.min(this.limit, this.tokens + elapsed * this.perSecond);
        return this.tokens;
    }

    available() {
        return this.refill();
    }

    /* Takes cost tokens now if there are enough. Background requests also leave the reserve. */
    tryTake(cost, background = false) {
        this.refill();
        const needed = cost + (background ? Math.min(this.reserve, this.limit - cost) : 0);
        if (this.tokens < needed) return false;
        this.tokens -= cost;
        return true;
    }

    /* Milliseconds until tryTake(cost, background) can succeed (0 if it can now). */
    waitMs(cost, background = false) {
        this.refill();
        const needed = cost + (background ? Math.min(this.reserve, this.limit - cost) : 0);
        if (this.tokens >= needed) return 0;
        return Math.ceil(((needed - this.tokens) / this.perSecond) * 1000);
    }
}

module.exports = { TokenBucket, LIMIT, REPLENISH_PER_SEC, USER_RESERVE };
