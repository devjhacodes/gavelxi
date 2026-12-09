# GavelXI — Live Multiplayer IPL Mega Auction

A real-time multiplayer IPL franchise and player auction web app built with **React**, **Vite**, **Tailwind CSS v4**, and **Firebase Realtime Database**, deployed on **Vercel** at [`gavelxi.vercel.app`](https://gavelxi.vercel.app).

## Features

- **10 Active IPL Franchises:** Fair, zero-bias franchise draft across CSK, MI, RCB, KKR, SRH, DC, RR, PBKS, GT, and LSG—every team starts at `0` points.
- **Franchise-Linked Right-To-Match (RTM):** Each manager gets **1 RTM card** to reclaim a player belonging to their franchise after the hammer drops, complete with a 1-tap counter-raise window for the winning bidder.
- **Star-First Balanced Mega Pool:** Automatically scales to room size (`2–10` managers) and squad size (`4, 5, 7, 11, 15, or 18` players), prioritizing famous current IPL stars and legends first while maintaining balanced role ratios across Batters, Bowlers, All-Rounders, and Wicketkeepers.
- **Skill-Based 100-Point Leaderboard:**
  - **70 pts — Squad Quality:** Average player rating of the manager's best valid Playing XI (max 4 overseas).
  - **25 pts — Squad Balance:** Evaluates multi-role squad depth across batters, bowlers, all-rounders, and wicketkeepers.
  - **5 pts — Auction Efficiency:** Rewards building a complete, high-rated squad while conserving purse.
  - **Exact-Tie Tiebreaker:** Exact point ties are decided by the highest-rated marquee player in the squad.
- **Real-Time Sync & Race-Condition Protection:** Uses Firebase `runTransaction` for atomic bidding/RTM claims and server-synced timestamps (`bidEndsAt`) so timers stay synchronized across mobile devices.

## Run Locally

```sh
npm install
npm run dev

