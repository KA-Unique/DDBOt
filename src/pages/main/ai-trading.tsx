import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { useApiBase } from '@/hooks/useApiBase';

type AnyMessage = Record<string, any>;
export type Candidate = { symbol: string; name: string; contract: 'DIGITOVER' | 'DIGITUNDER'; barrier: number; entryDigit: number; duration: number; confidence: number; sample: number; winRate: number };

const volatilityMarkets = (symbols: any[]) => symbols.filter(s => /volatility/i.test(String(s.display_name ?? s.submarket ?? '')) || /^R_/.test(String(s.symbol ?? ''))).filter(s => !s.is_trading_suspended);

const lastDigit = (quote: number, pip: number) => {
    const fixed = Number(quote).toFixed(Math.max(0, Math.min(8, pip)));
    return Number(fixed.replace('.', '').slice(-1));
};

const useDerivRequests = () => {
    const { connectionStatus } = useApiBase();
    const pending = useRef(new Map<number, { resolve: (v: AnyMessage) => void; reject: (e: Error) => void }>());
    const nextId = useRef(70000);
    useEffect(() => {
        const api = api_base.api;
        if (!api) return;
        const stream = api.onMessage();
        const sub = stream.subscribe((raw: unknown) => {
            const message = raw as AnyMessage;
            const id = Number(message?.req_id);
            const waiter = pending.current.get(id);
            if (!waiter) return;
            pending.current.delete(id);
            if (message.error) waiter.reject(new Error(message.error.message || 'Deriv request failed'));
            else waiter.resolve(message);
        });
        return () => {
            sub.unsubscribe();
            pending.current.forEach(p => p.reject(new Error('Connection changed')));
            pending.current.clear();
        };
    }, [connectionStatus]);
    return useCallback((payload: AnyMessage) => new Promise<AnyMessage>((resolve, reject) => {
        const api = api_base.api;
        if (!api || api.connection.readyState !== 1) { reject(new Error('Connect to Deriv first.')); return; }
        const req_id = ++nextId.current;
        pending.current.set(req_id, { resolve, reject });
        try { api.send({ ...payload, req_id }); }
        catch (error) { pending.current.delete(req_id); reject(error instanceof Error ? error : new Error('Request failed')); }
    }), []);
};

export const AIScanner = ({ onUseSignal }: { onUseSignal: (candidate: Candidate) => void }) => {
    const { connectionStatus, isAuthorized } = useApiBase();
    const request = useDerivRequests();
    const [scanning, setScanning] = useState(false);
    const [progress, setProgress] = useState('');
    const [results, setResults] = useState<Candidate[]>([]);
    const [error, setError] = useState('');
    const markets = volatilityMarkets(api_base.active_symbols as any[]);
    const scan = async () => {
        if (!isAuthorized) { setError('Log in to Deriv before scanning.'); return; }
        if (!markets.length) { setError('Volatility markets are not ready. Reconnect and try again.'); return; }
        setScanning(true); setError(''); setResults([]);
        const found: Candidate[] = [];
        const selected = markets.slice(0, 12);
        try {
            for (let i = 0; i < selected.length; i++) {
                const market = selected[i];
                setProgress(`Analysing ${market.display_name || market.symbol} (${i + 1}/${selected.length})`);
                const response = await request({ ticks_history: market.symbol, end: 'latest', count: 1000, style: 'ticks' });
                const prices = (response.history?.prices || []).map(Number);
                const pip = Math.abs(Number(api_base.pip_sizes?.[market.symbol] ?? 2));
                const digits = prices.map(p => lastDigit(p, pip));
                if (digits.length < 150) continue;
                const recent = digits.slice(-100);
                const frequencies = Array.from({ length: 10 }, (_, d) => recent.filter(x => x === d).length);
                for (const rule of [{ contract: 'DIGITOVER' as const, barrier: 2 }, { contract: 'DIGITOVER' as const, barrier: 3 }, { contract: 'DIGITUNDER' as const, barrier: 7 }, { contract: 'DIGITUNDER' as const, barrier: 6 }]) {
                    for (let entry = 0; entry <= 9; entry++) {
                        const outcomes = digits.slice(0, -1).map((d, idx) => d === entry ? digits[idx + 1] : -1).filter(d => d >= 0);
                        if (outcomes.length < 18) continue;
                        const wins = outcomes.filter(d => rule.contract === 'DIGITOVER' ? d > rule.barrier : d < rule.barrier).length;
                        const rate = wins / outcomes.length;
                        const recentCount = frequencies[entry];
                        const confidence = Math.round(Math.max(0, Math.min(95, rate * 75 + Math.min(outcomes.length, 100) / 100 * 10 + (recentCount >= 6 && recentCount <= 15 ? 8 : 0))));
                        if (rate >= 0.57 && outcomes.length >= 18 && confidence >= 55) found.push({ symbol: market.symbol, name: market.display_name || market.symbol, contract: rule.contract, barrier: rule.barrier, entryDigit: entry, duration: 1, confidence, sample: outcomes.length, winRate: Math.round(rate * 100) });
                    }
                }
            }
            found.sort((a, b) => b.confidence - a.confidence || b.winRate - a.winRate);
            setResults(found.slice(0, 8));
            if (!found.length) setError('No candidate passed the initial historical checks. Scan again later; do not force an entry.');
        } catch (e) { setError(e instanceof Error ? e.message : 'Scanner request failed.'); }
        finally { setScanning(false); setProgress(''); }
    };
    return <section className='ka-ai-panel'>
        <header className='ka-ai-heading'><div><h2>AI Scanner</h2><p>Independent Volatility-market analysis · Over 2, Over 3, Under 7 and Under 6</p></div><span className={isAuthorized ? 'ka-status online' : 'ka-status'}>{isAuthorized ? 'DERIV CONNECTED' : 'LOGIN REQUIRED'}</span></header>
        <button className='ka-primary' onClick={scan} disabled={scanning || connectionStatus !== 'opened'}>{scanning ? 'SCANNING…' : 'SCAN MARKETS'}</button>
        {scanning && <div className='ka-scan-progress'><div className='ka-scan-pulse' /><strong>{progress || 'Preparing scanner'}</strong><div className='ka-progress-track'><span /></div></div>}
        {error && <p className='ka-message'>{error}</p>}
        {results.map(c => <article className='ka-signal' key={c.symbol + c.contract + c.barrier + c.entryDigit}>
            <div><strong>{c.name}</strong><small>{c.contract === 'DIGITOVER' ? 'OVER' : 'UNDER'} {c.barrier} · {c.sample} historical samples</small></div>
            <div className='ka-signal-metrics'><span><small>ENTRY DIGIT TRIGGER</small><b>{c.entryDigit}</b></span><span><small>RECOMMENDED DURATION</small><b>{c.duration} tick</b></span><span><small>CONFIDENCE SCORE</small><b>{c.confidence}%</b></span></div>
            <button className='ka-secondary' onClick={() => onUseSignal(c)}>USE SIGNAL</button>
        </article>)}
        <p className='ka-footnote'>Historical results are estimates, not guarantees. Review the signal before placing a trade.</p>
    </section>;
};

export const AITrading = ({ signal }: { signal: Candidate | null }) => {
    const { isAuthorized, authData } = useApiBase();
    const request = useDerivRequests();
    const [symbol, setSymbol] = useState(signal?.symbol || 'R_100');
    const [contract, setContract] = useState<'DIGITOVER' | 'DIGITUNDER'>(signal?.contract || 'DIGITOVER');
    const [barrier, setBarrier] = useState(signal?.barrier ?? 2);
    const [entryDigit, setEntryDigit] = useState(signal?.entryDigit ?? 5);
    const [duration, setDuration] = useState(signal?.duration ?? 1);
    const [stake, setStake] = useState('0.35');
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [result, setResult] = useState<AnyMessage | null>(null);
    const armRef = useRef<{ phase: 'entry' | 'next'; subscriptionId?: string; symbol: string } | null>(null);
    const liveSub = useRef<{ unsubscribe: () => void } | null>(null);
    useEffect(() => { if (signal) { setSymbol(signal.symbol); setContract(signal.contract); setBarrier(signal.barrier); setEntryDigit(signal.entryDigit); setDuration(signal.duration); setStatus('Scanner signal loaded. Review settings, then press RUN.'); setResult(null); } }, [signal]);
    useEffect(() => () => { liveSub.current?.unsubscribe(); armRef.current = null; }, []);
    const placeTrade = async () => {
        if (!isAuthorized) { setStatus('Log in to Deriv before trading.'); return; }
        const amount = Number(stake);
        if (!Number.isFinite(amount) || amount <= 0) { setStatus('Enter a valid stake.'); return; }
        if (armRef.current) {
            liveSub.current?.unsubscribe();
            if (armRef.current.subscriptionId) api_base.api?.send({ forget: armRef.current.subscriptionId });
            armRef.current = null; setBusy(false); setStatus('Entry trigger cancelled.'); return;
        }
        if (!api_base.api || api_base.api.connection.readyState !== 1) { setStatus('Deriv connection is not ready.'); return; }
        setBusy(true); setResult(null); setStatus(`RUN armed. Waiting for entry digit ${entryDigit} on ${symbol}…`);
        armRef.current = { phase: 'entry', symbol };
        const stream = api_base.api.onMessage();
        liveSub.current = stream.subscribe(async (raw: unknown) => {
            const message = raw as AnyMessage;
            const tick = message.tick;
            if (!tick || tick.symbol !== symbol || !armRef.current) return;
            const pip = Math.abs(Number(api_base.pip_sizes?.[symbol] ?? 2));
            const digit = lastDigit(Number(tick.quote), pip);
            if (armRef.current.phase === 'entry') {
                if (digit === entryDigit) {
                    armRef.current.phase = 'next';
                    setStatus(`Entry digit ${entryDigit} detected. Waiting for the following tick…`);
                }
                return;
            }
            const active = armRef.current;
            armRef.current = null;
            liveSub.current?.unsubscribe();
            if (active.subscriptionId) api_base.api?.send({ forget: active.subscriptionId });
            setStatus('Following tick received. Requesting a fresh quote…');
            try {
                const proposal = await request({ proposal: 1, amount, basis: 'stake', contract_type: contract, currency: authData?.currency || 'USD', duration, duration_unit: 't', symbol, barrier: String(barrier) });
                const id = proposal.proposal?.id;
                if (!id) throw new Error('Deriv did not return a valid proposal.');
                setStatus('Fresh quote received. Buying contract…');
                const bought = await request({ buy: id, price: amount });
                setResult(bought.buy || bought);
                setStatus('Trade purchased successfully.');
            } catch (e) { setStatus(e instanceof Error ? e.message : 'Trade failed.'); }
            finally { setBusy(false); }
        });
        try {
            const subscription = await request({ ticks: symbol, subscribe: 1 });
            armRef.current && (armRef.current.subscriptionId = subscription.subscription?.id);
        } catch (e) {
            liveSub.current?.unsubscribe(); armRef.current = null; setBusy(false);
            setStatus(e instanceof Error ? e.message : 'Could not subscribe to live ticks.');
        }
    };
    return <section className='ka-ai-panel'>
        <header className='ka-ai-heading'><div><h2>AI Trading</h2><p>Review a scanner signal or configure a digits contract.</p></div><span className={isAuthorized ? 'ka-status online' : 'ka-status'}>{isAuthorized ? 'DERIV CONNECTED' : 'LOGIN REQUIRED'}</span></header>
        <div className='ka-trade-grid'>
            <label>MARKET<select value={symbol} onChange={e => setSymbol(e.target.value)}>{volatilityMarkets(api_base.active_symbols as any[]).map((s:any) => <option key={s.symbol} value={s.symbol}>{s.display_name || s.symbol}</option>)}</select></label>
            <label>CONTRACT<select value={contract} onChange={e => setContract(e.target.value as any)}><option value='DIGITOVER'>OVER</option><option value='DIGITUNDER'>UNDER</option></select></label>
            <label>BARRIER<input type='number' min='0' max='9' value={barrier} onChange={e => setBarrier(Number(e.target.value))} /></label>
            <label>ENTRY DIGIT<input type='number' min='0' max='9' value={entryDigit} onChange={e => setEntryDigit(Number(e.target.value))} /></label>
            <label>DURATION (TICKS)<select value={duration} onChange={e => setDuration(Number(e.target.value))}><option value='1'>1</option><option value='2'>2</option><option value='3'>3</option></select></label>
            <label>STAKE ({authData?.currency || 'USD'})<input value={stake} onChange={e => setStake(e.target.value)} inputMode='decimal' /></label>
        </div>
        <button className='ka-primary' disabled={!isAuthorized || (busy && !armRef.current)} onClick={placeTrade}>{busy ? (armRef.current ? 'CANCEL ARMED TRADE' : 'TRADE IN PROGRESS…') : 'RUN'}</button>
        {status && <p className='ka-message'>{status}</p>}
        {result && <div className='ka-trade-result'><strong>DERIV PURCHASE CONFIRMED</strong><span>Contract ID: {result.contract_id ?? '—'}</span><span>Purchase price: {result.buy_price ?? result.price ?? '—'}</span><span>Payout: {result.payout ?? '—'}</span></div>}
        <p className='ka-footnote'>RUN waits for the selected entry digit, then buys on the following tick using a fresh quote. Check the market, barrier, duration and stake before buying. Trading can result in loss.</p>
    </section>;
};
