# Contributing

Issues and pull requests are welcome.

```bash
npm install
npm run build
npm run typecheck
npm test
```

The server runs on Node.js 20 and newer; the development tools need 20.19 or newer. The tests start the built server (`dist/index.js`) as a real client would and talk to it over stdio, against a stand-in for the API.
