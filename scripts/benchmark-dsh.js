import { performance } from 'node:perf_hooks';
import { runInDsh, closeDsh, REPLY_MODEL } from '../tools/dsh-runtime.js';
// Read-only live probes. Run two processes with different DSH_REASONING_EFFORT
// values to compare reasoning controls without changing the bot's model.
const prompt = process.argv[2] || 'date_timeツールで東京の現在時刻を確認し、確認した時刻を一文で答えてください。';
try {
    for (let run = 1; run <= Number(process.env.BENCHMARK_RUNS || 1); run++) {
        const started = performance.now();
        const result = await runInDsh({ sessionId: `benchmark-${process.pid}-${run}`, content: prompt });
        console.log(JSON.stringify({ event: 'benchmark_result', model: REPLY_MODEL,
            effort: process.env.DSH_REASONING_EFFORT || 'medium', run,
            duration_ms: Math.round(performance.now() - started), answer: result }));
    }
} finally { await closeDsh(); }
