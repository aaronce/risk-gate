# Security policy

## Reporting a vulnerability

Please report security problems privately, using GitHub's private vulnerability reporting: open the repository's **Security** tab and choose
**Report a vulnerability**. Please do not open a public issue for a vulnerability, and do not include real API keys or tokens in any report.

You can expect an acknowledgement, and a fix or a mitigation note as soon as the maintainers can produce one. This is a volunteer project and
there is no service-level agreement.

## Scope and deployment notes

- The service has one secret of its own, `RISK_GATE_TOKEN` (the bearer token for `/v1/*`), and holds your Alpaca market-data keys. Set them as
  platform secrets or service variables, never in a committed file. Rotate any value that was ever exposed.
- `GET /health` is intentionally unauthenticated and returns only run timestamps and error strings from the last runs.
- Use the Alpaca **market data** keys only; the service never places orders and needs no trading permission.
- Run exactly one replica of the container (see the README); put it behind HTTPS (Railway and Cloudflare do this for you).
