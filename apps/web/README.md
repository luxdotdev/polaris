# Web App

The Web App runs the Desktop App renderer over the Polaris Relay. See [bridge methods](METHODS.md) for the supported features and [Web App origin](server/README.md) for the build, configuration and sign-in flow.

Serve the Web App on its own HTTPS origin. If you self-host it, your reverse proxy must not strip or replace `Strict-Transport-Security: max-age=63072000; includeSubDomains` or `Cross-Origin-Opener-Policy: same-origin`. All subdomains of that origin must support HTTPS too.
