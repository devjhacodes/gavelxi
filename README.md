# IPL Mega Auction

A real-time multiplayer IPL franchise and player auction built with React, Vite, Tailwind CSS v4, and Firebase Realtime Database.

## Run locally

```sh
npm install
npm run dev
```

The Firebase Realtime Database configuration is in `src/firebase.js`. Configure database security rules for your deployment before sharing the app publicly. Rooms are stored under `ipl-mega-auction/rooms/{CODE}`.

## Play

Create a room, copy its invite link, and have 2–10 managers join. The host chooses the purse, squad size, and bid timer before starting. Each item’s absolute `bidEndsAt` is stored in Firebase; clients derive the countdown from that timestamp. Bids and auction advancement use Realtime Database transactions to keep room state consistent when managers act at the same time.

The local player catalog and franchise list live in `src/data/iplPlayers.js` and `src/data/iplTeams.js`. Auction player records are local estimates assembled for gameplay, not an official statistical dataset.
