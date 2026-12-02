# 0002. Installers are not code-signed (for now)

**Decision:** the first releases are unsigned. macOS and Windows will show an untrusted-app warning; the README explains how to open the app and how to verify `SHA256SUMS.txt`.

**Why:** signing costs money every year (Apple Developer, a Windows certificate) and the project has no budget yet. There is no automatic update either, so users download a new installer each time and see the warning each time.

**Revisit when:** there are regular users, or funding. Signing on macOS first is the cheapest step with the biggest effect.
