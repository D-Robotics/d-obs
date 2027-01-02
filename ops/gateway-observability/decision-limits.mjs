// Input is an admitted automatic request. Never trust a caller to extend a lease.
const header = 'x-rdk-decision-timeout-ms';
const invalid = () => Object.assign(new Error('gateway_auto_request_invalid'), {
  code:'gateway_auto_request_invalid', statusCode:400, retryable:false,
});

export function decisionWindow(req, body, maximum) {
  const raw = req.headers?.[header];
  if (raw === undefined) {
    // Older Studios cannot pass a remaining duration. A declaration-only turn
    // is already bounded by the dispatch budget, including after the first delta.
    return body.tools?.length === 1 && body.tools[0]?.function?.name === 'turn_decision'
      ? maximum : undefined;
  }
  const keys = (req.rawHeaders ?? []).filter((v,i) => i % 2 === 0 && v.toLowerCase() === header);
  if (keys.length !== 1 || typeof raw !== 'string' || !/^[1-9][0-9]{0,4}$/.test(raw) || Number(raw)>maximum)
    throw invalid();
  return Number(raw);
}

function officialFlash(target) {
  if (target.model !== 'glm-5.3-flash') return false;
  const url = new URL(target.baseUrl);
  return url.protocol === 'https:' && url.hostname === 'open.bigmodel.cn' && !url.port &&
    !url.username && !url.password && !url.search && !url.hash &&
    /^\/api\/(?:coding\/)?paas\/v4\/?$/.test(url.pathname);
}

// Apply after provider preparation. No changes to user messages, schemas or other models.
export function nativeOutputLimit(body, target, decision) {
  if (!officialFlash(target)) return body;
  const {max_completion_tokens, ...wire} = body;
  const limits = [max_completion_tokens,wire.max_tokens].filter(n=>n!=null);
  if (!limits.length || limits.some(n=>!Number.isSafeInteger(n) || n<1)) throw invalid();
  wire.max_tokens = Math.min(...limits);
  if (decision && (wire.thinking?.type === 'disabled' || wire.enable_thinking === false)) {
    // GLM-5.3-Flash supports enabled thinking only.
    delete wire.enable_thinking;
    wire.thinking = {...wire.thinking,type:'enabled'};
    wire.reasoning_effort = 'low';
  }
  return wire;
}

// SSE packets are not tokens. Use provider usage when present. Keep the
// independent time bound even when usage is only present in the last frame.
export function enforceUsage(usage, wire, target, services) {
  if (!usage || !officialFlash(target)) return;
  const outputs = [usage.completion_tokens, usage.output_tokens].filter(n => n != null);
  if (outputs.some(n => !Number.isSafeInteger(n) || n < 0)) {
    throw Object.assign(new Error('gateway_auto_invalid_response'), {
      code:'gateway_auto_invalid_response', statusCode:502, retryable:false,
    });
  }
  if (outputs.some(n => n > wire.max_tokens)) {
    // Preserve the upstream usage report once, without synthesizing a token count.
    if (Number.isSafeInteger(usage.total_tokens) && usage.total_tokens >= Math.max(...outputs))
      services.usage(usage.total_tokens);
    throw Object.assign(new Error('gateway_auto_output_budget_exhausted'), {
      code:'gateway_auto_output_budget_exhausted', statusCode:502,
      stage:'stream', source:'upstream', retryable:false, recovery:'none',
    });
  }
}
