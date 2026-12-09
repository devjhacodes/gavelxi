import { franchiseById, getLeaderboard, managerSquad, ROLES } from '../game.js'

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const matchesPerMatchupFor = (managerCount) => (managerCount === 2 ? 6 : managerCount <= 4 ? 4 : 2)
const numberOr = (value, fallback) => (
  value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback
)
const oversFromBalls = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`

function createRandom(seedText) {
  let seed = 2166136261
  for (let index = 0; index < seedText.length; index += 1) {
    seed ^= seedText.charCodeAt(index)
    seed = Math.imul(seed, 16777619)
  }
  return () => {
    seed += 0x6D2B79F5
    let value = seed
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function battingStrength(player) {
  const average = numberOr(player.battingAvg, 20)
  const strikeRate = numberOr(player.strikeRate, player.role === 'BOWL' ? 85 : 125)
  const roleBonus = player.role === 'BAT' || player.role === 'WK' ? 16 : player.role === 'AR' ? 8 : 0
  return average * 1.15 + strikeRate * 0.22 + roleBonus
}

function bowlingStrength(player) {
  const matches = Math.max(1, numberOr(player.matches, 1))
  const wicketRate = numberOr(player.wickets, 0) / matches
  const average = numberOr(player.bowlingAvg, 32)
  const economy = numberOr(player.economy, 8.5)
  const roleBonus = player.role === 'BOWL' ? 10 : player.role === 'AR' ? 5 : 0
  return wicketRate * 28 + (32 - average) * 0.45 + (8.5 - economy) * 3 + roleBonus
}

function pickPlayingXI(squad, squadSize) {
  const overseasLimit = 4
  const xiLimit = Math.min(11, squadSize, squad.length)
  const selected = []
  const alreadySelected = new Set()
  const overseasCount = () => selected.filter((player) => player.isOverseas).length
  const addBest = (filter) => {
    const candidate = squad
      .filter((player) => !alreadySelected.has(player.id) && filter(player))
      .sort((a, b) => battingStrength(b) - battingStrength(a))
      .find((player) => !player.isOverseas || overseasCount() < overseasLimit)
    if (!candidate) return
    selected.push(candidate)
    alreadySelected.add(candidate.id)
  }

  ROLES.forEach((role) => addBest((player) => player.role === role))
  squad
    .filter((player) => !alreadySelected.has(player.id))
    .sort((a, b) => battingStrength(b) - battingStrength(a))
    .forEach((player) => {
      if (selected.length >= xiLimit) return
      if (player.isOverseas && overseasCount() >= overseasLimit) return
      selected.push(player)
      alreadySelected.add(player.id)
    })

  return selected.sort((a, b) => battingStrength(b) - battingStrength(a))
}

function makeLeagueTeams(leaderboard, squadSize) {
  return leaderboard.map(({ id, manager, score }) => {
    const franchise = franchiseById(manager.teamId)
    const squad = managerSquad(manager).map(({ player, price }) => ({
      ...player,
      soldPrice: Number(price || 0),
      statsKey: `${id}:${player.id}`,
    }))
    const xi = pickPlayingXI(squad, squadSize)
    const dedicatedBowlers = xi
      .filter((player) => player.role === 'BOWL' || player.role === 'AR')
      .sort((a, b) => bowlingStrength(b) - bowlingStrength(a))
    const partTimers = xi
      .filter((player) => !dedicatedBowlers.some((bowler) => bowler.id === player.id))
      .sort((a, b) => bowlingStrength(b) - bowlingStrength(a))
    const bowlingOptions = [...dedicatedBowlers, ...partTimers].slice(0, 6)
    const finalTeamScore = score.total

    return {
      id,
      manager,
      franchise,
      finalTeamScore,
      playerRatingScore: score.playerRatingScore,
      balanceScore: score.balanceScore,
      auctionEfficiencyScore: score.auctionEfficiencyScore,
      marqueeRatings: score.marqueeRatings,
      remainingPurse: score.remainingPurse,
      squad,
      xi,
      bowlingOptions,
      table: {
        managerId: id,
        manager,
        franchise,
        label: `${franchise?.name || 'Independent XI'} (${manager.name})`,
        finalTeamScore,
        playerRatingScore: score.playerRatingScore,
        balanceScore: score.balanceScore,
        auctionEfficiencyScore: score.auctionEfficiencyScore,
        marqueeRatings: score.marqueeRatings,
        remainingPurse: score.remainingPurse,
        played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        points: 0,
        runsFor: 0,
        oversFor: 0,
        runsAgainst: 0,
        oversAgainst: 0,
        netRunRate: 0,
      },
    }
  }).sort((a, b) => a.id.localeCompare(b.id))
}

function makePlayerSeasonStats(teams) {
  return teams.flatMap((team) => team.squad.map((player) => ({
    ...player,
    managerId: team.id,
    managerName: team.manager.name,
    franchise: team.franchise,
    matchesPlayed: 0,
    innings: 0,
    runs: 0,
    ballsFaced: 0,
    dismissals: 0,
    fours: 0,
    sixes: 0,
    wickets: 0,
    runsConceded: 0,
    ballsBowled: 0,
    dotBalls: 0,
    catches: 0,
    runouts: 0,
    fieldingImpact: 0,
    bestBowling: { wickets: 0, runs: Infinity },
    impactPoints: 0,
    simulatedMatchImpact: 0,
    valuePerCrore: 0,
  })))
}

function getPlayerStat(statsByKey, player) {
  return player?.statsKey ? statsByKey.get(player.statsKey) : undefined
}

function chooseBowler(team, overIndex, oversUsed) {
  const options = team.bowlingOptions
  for (let offset = 0; offset < options.length; offset += 1) {
    const index = (overIndex + offset) % options.length
    const candidate = options[index]
    if ((oversUsed.get(candidate.id) || 0) < 4) return candidate
  }
  return null
}

function scoreValue(random, batter, bowler, battingTeam, target, runs, overIndex, positionIndex) {
  const average = numberOr(batter.battingAvg, batter.role === 'BOWL' ? 8 : 20)
  const strikeRate = numberOr(batter.strikeRate, batter.role === 'BOWL' ? 85 : 125)
  const economy = numberOr(bowler.economy, 8.5)
  const bowlingAverage = numberOr(bowler.bowlingAvg, 32)
  const requiredRate = Number.isFinite(target)
    ? Math.max(0, (target - runs) / Math.max(1, (20 - overIndex) * 6)) * 100
    : 0
  const pressureFactor = Number.isFinite(target)
    ? clamp(1 + (requiredRate - strikeRate) / 1800, 0.9, 1.12)
    : 1
  const positionFactor = positionIndex >= 6 ? 1.06 : positionIndex < 3 ? 1.02 : 1
  const attackFactor = clamp(
    (strikeRate / 135)
      * pressureFactor
      * positionFactor
      * clamp(1 + (economy - 8.5) * 0.018 + (bowlingAverage - 30) * 0.0007, 0.82, 1.16),
    0.72,
    1.34,
  )
  const pFour = clamp(0.135 + (attackFactor - 1) * 0.12, 0.065, 0.23)
  const pSix = clamp(0.045 + (attackFactor - 1) * 0.07, 0.015, 0.12)
  const pOne = clamp(0.34 + (average - 25) * 0.001, 0.24, 0.42)
  const pTwo = 0.08
  const pThree = 0.01
  const probability = random()

  if (probability < pOne) return 1
  if (probability < pOne + pTwo) return 2
  if (probability < pOne + pTwo + pThree) return 3
  if (probability < pOne + pTwo + pThree + pFour) return 4
  if (probability < pOne + pTwo + pThree + pFour + pSix) return 6
  return 0
}

function wicketProbability(batter, bowler, overIndex, target, runs) {
  const bowlerMatches = Math.max(1, numberOr(bowler.matches, 1))
  const wicketRate = numberOr(bowler.wickets, 0) / bowlerMatches
  const bowlingAverage = numberOr(bowler.bowlingAvg, 32)
  const economy = numberOr(bowler.economy, 8.5)
  const battingAverage = numberOr(batter.battingAvg, batter.role === 'BOWL' ? 8 : 20)
  const requiredRate = Number.isFinite(target)
    ? Math.max(0, (target - runs) / Math.max(1, (20 - overIndex) * 6)) * 100
    : 0
  const pressure = Number.isFinite(target) ? clamp((requiredRate - 8) * 0.0012, 0, 0.012) : 0
  const lateOvers = overIndex >= 15 ? 0.006 : 0
  return clamp(
    0.04
      + wicketRate * 0.012
      + (30 - bowlingAverage) * 0.00045
      + (8.5 - economy) * 0.002
      - (battingAverage - 25) * 0.00022
      + pressure
      + lateOvers,
    0.025,
    0.095,
  )
}

function simulateInnings(battingTeam, bowlingTeam, statsByKey, random, target = Infinity) {
  const batters = battingTeam.xi
  if (!batters.length) {
    return { runs: 0, wickets: 0, balls: 0, nrrOvers: 20, battingCard: [], bowlingCard: [] }
  }

  const bowlingOptions = bowlingTeam.bowlingOptions.length
    ? bowlingTeam
    : { ...bowlingTeam, bowlingOptions: bowlingTeam.xi }
  const oversUsed = new Map()
  const inningsBatters = new Set()
  const batterLines = new Map()
  const bowlerLines = new Map()
  let strikerIndex = 0
  let nonStrikerIndex = 1
  let nextBatterIndex = 2
  let runs = 0
  let wickets = 0
  let balls = 0
  let allOut = false

  for (let over = 0; over < 20 && wickets < 10 && !allOut && runs < target; over += 1) {
    const bowler = chooseBowler(bowlingOptions, over, oversUsed)
    if (!bowler) break
    oversUsed.set(bowler.id, (oversUsed.get(bowler.id) || 0) + 1)
    const bowlerStats = getPlayerStat(statsByKey, bowler)
    let bowlerLine = bowlerLines.get(bowler.statsKey)
    if (!bowlerLine) {
      bowlerLine = { player: bowler, runs: 0, wickets: 0, balls: 0, dotBalls: 0 }
      bowlerLines.set(bowler.statsKey, bowlerLine)
    }

    for (let ball = 0; ball < 6 && wickets < 10 && !allOut && runs < target; ball += 1) {
      const batter = batters[strikerIndex]
      if (!batter) break
      const batterStats = getPlayerStat(statsByKey, batter)
      let batterLine = batterLines.get(batter.statsKey)
      if (!batterLine) {
        batterLine = { player: batter, runs: 0, balls: 0, dismissed: false }
        batterLines.set(batter.statsKey, batterLine)
      }
      if (!inningsBatters.has(batter.id)) {
        inningsBatters.add(batter.id)
        if (batterStats) batterStats.innings += 1
      }
      batterLine.balls += 1
      bowlerLine.balls += 1
      balls += 1
      if (batterStats) batterStats.ballsFaced += 1
      if (bowlerStats) bowlerStats.ballsBowled += 1

      if (random() < wicketProbability(batter, bowler, over, target, runs)) {
        wickets += 1
        batterLine.dismissed = true
        if (batterStats) batterStats.dismissals += 1
        const runOut = random() < 0.1
        const fielderPool = bowlingTeam.xi.filter((player) => player.id !== bowler.id)
        const fielder = fielderPool.length ? fielderPool[Math.floor(random() * fielderPool.length)] : bowler
        const fielderStats = getPlayerStat(statsByKey, fielder)
        if (runOut) {
          bowlerLine.runs += 0
          if (fielderStats) {
            fielderStats.runouts += 1
            fielderStats.fieldingImpact += 10
          }
        } else {
          bowlerLine.wickets += 1
          if (bowlerStats) bowlerStats.wickets += 1
          if (random() < 0.72 && fielderStats) {
            fielderStats.catches += 1
            fielderStats.fieldingImpact += 8
          }
        }
        strikerIndex = nextBatterIndex
        nextBatterIndex += 1
        if (strikerIndex >= batters.length) {
          allOut = true
          break
        }
        continue
      }

      const scored = scoreValue(random, batter, bowler, battingTeam, target, runs, over, strikerIndex)
      runs += scored
      batterLine.runs += scored
      bowlerLine.runs += scored
      if (batterStats) {
        batterStats.runs += scored
        if (scored === 4) batterStats.fours += 1
        if (scored === 6) batterStats.sixes += 1
      }
      if (bowlerStats) {
        bowlerStats.runsConceded += scored
        if (scored === 0) bowlerStats.dotBalls += 1
      }
      if (scored === 0) bowlerLine.dotBalls += 1
      if (scored % 2 === 1) [strikerIndex, nonStrikerIndex] = [nonStrikerIndex, strikerIndex]
    }
    if (wickets < 10 && !allOut && runs < target) [strikerIndex, nonStrikerIndex] = [nonStrikerIndex, strikerIndex]

  }

  for (const { player, runs: conceded, wickets: bowlerWickets } of bowlerLines.values()) {
    const playerStats = getPlayerStat(statsByKey, player)
    if (playerStats && (bowlerWickets > playerStats.bestBowling.wickets
      || (bowlerWickets === playerStats.bestBowling.wickets && conceded < playerStats.bestBowling.runs))) {
      playerStats.bestBowling = { wickets: bowlerWickets, runs: conceded }
    }
  }

  const battingCard = [...batterLines.values()].map(({ player, runs: batterRuns, balls: faced, dismissed }) => ({
    id: player.id,
    name: player.name,
    runs: batterRuns,
    balls: faced,
    dismissed,
  }))
  const bowlingCard = [...bowlerLines.values()].map(({ player, runs: conceded, wickets: bowlerWickets, balls: bowled, dotBalls }) => ({
    id: player.id,
    name: player.name,
    runs: conceded,
    wickets: bowlerWickets,
    balls: bowled,
    dotBalls,
    economy: bowled ? (conceded / (bowled / 6)) : 0,
  }))

  return {
    runs,
    wickets,
    balls,
    nrrOvers: allOut || wickets >= 10 ? 20 : Math.max(1 / 6, balls / 6),
    battingCard,
    bowlingCard,
  }
}

function scoreLine(innings) {
  return `${innings.runs}/${innings.wickets}`
}

function addInningsToTable(team, innings, oppositionInnings) {
  team.table.played += 1
  team.table.runsFor += innings.runs
  team.table.oversFor += innings.nrrOvers
  team.table.runsAgainst += oppositionInnings.runs
  team.table.oversAgainst += oppositionInnings.nrrOvers
}

function makeMatchText(home, homeInnings, away, awayInnings) {
  const homeLabel = `${home.franchise?.short || 'XI'} (${home.manager.name})`
  const awayLabel = `${away.franchise?.short || 'XI'} (${away.manager.name})`
  if (homeInnings.runs === awayInnings.runs) {
    return `${homeLabel} ${scoreLine(homeInnings)} tied with ${awayLabel} ${scoreLine(awayInnings)}`
  }
  if (homeInnings.runs > awayInnings.runs) {
    return `${homeLabel} ${scoreLine(homeInnings)} beat ${awayLabel} ${scoreLine(awayInnings)} by ${homeInnings.runs - awayInnings.runs} runs`
  }
  const wicketsRemaining = Math.max(1, away.xi.length - 1 - awayInnings.wickets)
  return `${awayLabel} ${scoreLine(awayInnings)} beat ${homeLabel} ${scoreLine(homeInnings)} by ${wicketsRemaining} wickets`
}

function makeImpactAwards(players) {
  const seasonPlayers = players.map((player) => {
    const economy = player.ballsBowled ? player.runsConceded / (player.ballsBowled / 6) : 0
    const strikeRate = player.ballsFaced ? (player.runs / player.ballsFaced) * 100 : 0
    const economyBonus = player.ballsBowled >= 12 ? Math.max(0, 8 - economy) * 2 : 0
    const strikeRateBonus = player.ballsFaced >= 30 ? Math.max(0, strikeRate - 100) * 0.1 : 0
    const simulatedMatchImpact = player.runs
      + player.wickets * 25
      + economyBonus
      + strikeRateBonus
      + player.fieldingImpact
    const impactPoints = Math.round(simulatedMatchImpact)
    const valuePerCrore = simulatedMatchImpact / Math.max(0.5, player.soldPrice)
    return {
      ...player,
      battingAverage: player.dismissals ? player.runs / player.dismissals : player.runs,
      strikeRate,
      economy,
      overs: oversFromBalls(player.ballsBowled),
      bestFigures: player.bestBowling.runs === Infinity
        ? '0/0'
        : `${player.bestBowling.wickets}/${player.bestBowling.runs}`,
      simulatedMatchImpact: Number(simulatedMatchImpact.toFixed(2)),
      impactPoints,
      valuePerCrore: Number(valuePerCrore.toFixed(2)),
    }
  })
  const by = (compare, eligible = () => true) => (
    [...seasonPlayers].filter(eligible).sort(compare)[0] || null
  )
  const byName = (a, b) => a.name.localeCompare(b.name) || a.managerName.localeCompare(b.managerName)

  return {
    players: seasonPlayers,
    orangeCap: by(
      (a, b) => b.runs - a.runs || b.strikeRate - a.strikeRate || byName(a, b),
      (player) => player.matchesPlayed > 0,
    ),
    purpleCap: by(
      (a, b) => b.wickets - a.wickets || a.economy - b.economy || byName(a, b),
      (player) => player.matchesPlayed > 0,
    ),
    mvp: by(
      (a, b) => b.impactPoints - a.impactPoints || b.runs - a.runs || byName(a, b),
      (player) => player.matchesPlayed > 0,
    ),
    mostOverpaid: by(
      (a, b) => a.valuePerCrore - b.valuePerCrore || byName(a, b),
      (player) => player.soldPrice >= 5,
    ),
    bestValue: by(
      (a, b) => b.valuePerCrore - a.valuePerCrore || b.impactPoints - a.impactPoints || byName(a, b),
      (player) => player.soldPrice > 0,
    ),
  }
}

export function simulateSeason(room, leaderboard = getLeaderboard(room)) {
  const squadSize = Number(room?.squadSize || room?.settings?.squadSize || 15)
  const teams = makeLeagueTeams(leaderboard, squadSize)
  const players = makePlayerSeasonStats(teams)
  const statsByKey = new Map(players.map((player) => [player.statsKey, player]))
  const pairings = []
  for (let left = 0; left < teams.length; left += 1) {
    for (let right = left + 1; right < teams.length; right += 1) {
      pairings.push({
        leftId: teams[left].id,
        rightId: teams[right].id,
        leftName: teams[left].manager.name,
        rightName: teams[right].manager.name,
        leftWins: 0,
        rightWins: 0,
        draws: 0,
        matches: [],
      })
    }
  }

  const seedData = teams.map((team) => [
    team.id,
    team.manager.teamId || '',
    team.squad.map((player) => `${player.id}:${player.soldPrice}`).sort().join(','),
  ].join(':')).join('|')
  const random = createRandom(seedData)
  const matchesPerMatchup = matchesPerMatchupFor(teams.length)
  const matchResults = []
  let matchNumber = 0

  pairings.forEach((pairing) => {
    const first = teams.find((team) => team.id === pairing.leftId)
    const second = teams.find((team) => team.id === pairing.rightId)
    for (let meeting = 0; meeting < matchesPerMatchup; meeting += 1) {
      const home = meeting % 2 === 0 ? first : second
      const away = meeting % 2 === 0 ? second : first
      for (const team of [home, away]) {
        team.xi.forEach((player) => {
          const playerStats = getPlayerStat(statsByKey, player)
          if (playerStats) playerStats.matchesPlayed += 1
        })
      }
      const homeInnings = simulateInnings(home, away, statsByKey, random)
      const awayInnings = simulateInnings(away, home, statsByKey, random, homeInnings.runs + 1)
      addInningsToTable(home, homeInnings, awayInnings)
      addInningsToTable(away, awayInnings, homeInnings)

      let winnerId = null
      if (homeInnings.runs > awayInnings.runs) {
        winnerId = home.id
        home.table.wins += 1
        home.table.points += 2
        away.table.losses += 1
        if (home.id === pairing.leftId) pairing.leftWins += 1
        else pairing.rightWins += 1
      } else if (awayInnings.runs > homeInnings.runs) {
        winnerId = away.id
        away.table.wins += 1
        away.table.points += 2
        home.table.losses += 1
        if (away.id === pairing.leftId) pairing.leftWins += 1
        else pairing.rightWins += 1
      } else {
        home.table.draws += 1
        away.table.draws += 1
        home.table.points += 1
        away.table.points += 1
        pairing.draws += 1
      }

      const result = {
        id: `match-${String(++matchNumber).padStart(3, '0')}`,
        leftManagerId: pairing.leftId,
        rightManagerId: pairing.rightId,
        homeManagerId: home.id,
        awayManagerId: away.id,
        homeLabel: `${home.franchise?.short || 'XI'} (${home.manager.name})`,
        awayLabel: `${away.franchise?.short || 'XI'} (${away.manager.name})`,
        homeScore: homeInnings,
        awayScore: awayInnings,
        winnerId,
        resultText: makeMatchText(home, homeInnings, away, awayInnings),
      }
      matchResults.push(result)
      pairing.matches.push(result)
    }
  })

  teams.forEach((team) => {
    team.table.netRunRate = team.table.oversFor && team.table.oversAgainst
      ? Number((team.table.runsFor / team.table.oversFor - team.table.runsAgainst / team.table.oversAgainst).toFixed(3))
      : 0
  })
  const rankedStandings = teams.map((team) => team.table).sort((a, b) => b.finalTeamScore - a.finalTeamScore)
  const standings = []
  while (rankedStandings.length) {
    const leadingScore = rankedStandings[0].finalTeamScore
    const closeScores = rankedStandings.filter((team) => leadingScore - team.finalTeamScore <= 0.5)
    closeScores.sort((a, b) => {
      for (let index = 0; index < Math.max(a.marqueeRatings.length, b.marqueeRatings.length, 2); index += 1) {
        const difference = Number(b.marqueeRatings[index] || 0) - Number(a.marqueeRatings[index] || 0)
        if (difference) return difference
      }
      return b.remainingPurse - a.remainingPurse
        || a.manager.name.localeCompare(b.manager.name)
        || a.managerId.localeCompare(b.managerId)
    })
    standings.push(...closeScores)
    const closeIds = new Set(closeScores.map((team) => team.managerId))
    for (let index = rankedStandings.length - 1; index >= 0; index -= 1) {
      if (closeIds.has(rankedStandings[index].managerId)) rankedStandings.splice(index, 1)
    }
  }
  const standingsWithRank = standings.map((team, index) => ({
    ...team,
    rank: index + 1,
  }))

  const awardResults = makeImpactAwards(players)
  return {
    matchesPerMatchup,
    standings: standingsWithRank,
    matches: matchResults,
    headToHead: pairings,
    squads: teams.map((team) => ({
      managerId: team.id,
      manager: team.manager,
      franchise: team.franchise,
      finalTeamScore: team.finalTeamScore,
      playerRatingScore: team.playerRatingScore,
      balanceScore: team.balanceScore,
      auctionEfficiencyScore: team.auctionEfficiencyScore,
      squad: team.squad,
      xi: team.xi,
    })),
    awards: {
      orangeCap: awardResults.orangeCap,
      purpleCap: awardResults.purpleCap,
      mvp: awardResults.mvp,
      mostOverpaid: awardResults.mostOverpaid,
      bestValue: awardResults.bestValue,
    },
  }
}
