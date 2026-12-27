# Deploy

How to ship TDZ to the Mac. Back to the [index](../index.md).

## Before you start

- [ ] Tests are green
- [x] You have read the [field manual](../index.md#conventions)

## Steps

```sh
git pull --ff-only
npm ci
npm run build
launchctl kickstart -k gui/$(id -u)/tdz.server
```

Watch the log for a minute: `tail -f ~/Library/Logs/tdz.log`.

## Rollback

If the deploy goes wrong, roll back to the previous commit and deploy again:

```sh
git checkout HEAD~1 && npm run build
```

## Checklist after the deploy

1. Open the app on the phone.
2. Start a session.
3. Make sure the **deploy** skill still shows up for every agent.
