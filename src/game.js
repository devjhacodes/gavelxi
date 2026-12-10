import { IPL_PLAYERS, PLAYER_BY_ID } from './data/iplPlayers.js'
import { IPL_TEAMS } from './data/iplTeams.js'

export const DEFAULT_SETTINGS = { purse: 150, squadSize: 11, timerDuration: 15 }
export const ROLES = ['BAT', 'BOWL', 'WK', 'AR']

const SQUAD_SIZE_RULES = {
  4: {
    minRoleCount: { BAT: 1, BOWL: 1, AR: 1, WK: 1 },
    balanceTargets: [{ BAT: 1, BOWL: 1, AR: 1, WK: 1 }],
    maxOverseas: 2,
    penaltyPerSlot: 2.5,
  },
  5: {
    minRoleCount: { BAT: 2, BOWL: 2, AR: 1, WK: 1 },
    balanceTargets: [{ BAT: 2, BOWL: 1, AR: 1, WK: 1 }, { BAT: 1, BOWL: 2, AR: 1, WK: 1 }],
    maxOverseas: 2,
    penaltyPerSlot: 3.5,
  },
  7: {
    minRoleCount: { BAT: 3, BOWL: 3, AR: 1, WK: 1 },
    balanceTargets: [{ BAT: 3, BOWL: 2, AR: 1, WK: 1 }, { BAT: 2, BOWL: 3, AR: 1, WK: 1 }],
    maxOverseas: 3,
    penaltyPerSlot: 3,
  },
  11: {
    minRoleCount: { BAT: 4, BOWL: 4, AR: 2, WK: 1 },
    balanceTargets: [{ BAT: 4, BOWL: 4, AR: 2, WK: 1 }],
    maxOverseas: 4,
    penaltyPerSlot: 2.5,
  },
}

function getSquadSizeRules(squadSize) {
  const rules = SQUAD_SIZE_RULES[Number(squadSize)]
  if (!rules) throw new Error(`Unsupported squad size: ${squadSize}`)
  return rules
}

export function getMaxOverseasForSquadSize(squadSize) {
  return getSquadSizeRules(squadSize).maxOverseas
}

function asRecord(value) {
  if (Array.isArray(value)) {
    return Object.fromEntries(value.filter(Boolean).map((entry, index) => [entry.id || String(index), entry]))
  }
  return value && typeof value === 'object' ? value : {}
}

function asList(value) {
  if (Array.isArray(value)) return value.filter(Boolean)
  return value && typeof value === 'object' ? Object.values(value).filter(Boolean) : []
}

function normalizeManager(manager) {
  if (!manager || typeof manager !== 'object') return
  manager.squad = asList(manager.squad)
  manager.bids = asRecord(manager.bids)
  if (manager.rtmRemaining !== 0 && manager.rtmRemaining !== 1) manager.rtmRemaining = 1
  if (!manager.teamCode && manager.teamId) manager.teamCode = franchiseById(manager.teamId)?.short || null
}

function getTimerDuration(room) {
  return Number(room?.timerDuration || room?.settings?.timerDuration || DEFAULT_SETTINGS.timerDuration)
}

function getSquadSize(room) {
  const squadSize = Number(room?.squadSize || room?.settings?.squadSize || DEFAULT_SETTINGS.squadSize)
  return SQUAD_SIZE_RULES[squadSize] ? squadSize : DEFAULT_SETTINGS.squadSize
}

export function normalizeRoomState(room) {
  if (!room || typeof room !== 'object') return room
  room.settings = { ...DEFAULT_SETTINGS, ...(room.settings || {}) }
  room.timerDuration = getTimerDuration(room)
  room.settings.timerDuration = room.timerDuration
  room.squadSize = getSquadSize(room)
  room.settings.squadSize = room.squadSize
  room.itemIndex = Number.isInteger(Number(room.itemIndex)) ? Number(room.itemIndex) : 0
  room.managers = asRecord(room.managers)
  Object.values(room.managers).forEach(normalizeManager)
  room.teams = asRecord(room.teams)
  room.soldTeams = asRecord(room.soldTeams)
  room.soldFranchises = asRecord(room.soldFranchises)
  room.soldPlayers = asRecord(room.soldPlayers)
  room.bids = asRecord(room.bids)
  const activeTeamIds = new Set(IPL_TEAMS.map((team) => team.id))
  room.teamOrder = asList(room.teamOrder).filter((teamId) => activeTeamIds.has(teamId))
  room.teamPool = asList(room.teamPool).filter((teamId) => activeTeamIds.has(teamId))
  if (!room.teamPool.length) room.teamPool = room.teamOrder.length ? [...room.teamOrder] : IPL_TEAMS.map((team) => team.id)
  room.teamOrder = [...room.teamPool]
  if (room.phase === 'franchises' && !activeTeamIds.has(room.currentTeamId)) {
    room.currentTeamId = room.teamPool.find((teamId) => !room.teams?.[teamId]) || null
    room.itemIndex = Math.max(0, room.teamPool.indexOf(room.currentTeamId))
    room.currentBid = 0.5
    room.currentBidder = null
  }
  room.playerPool = asList(room.playerPool)
  room.unsoldPlayers = asList(room.unsoldPlayers)
  room.unsoldPool = asList(room.unsoldPool)
  return room
}

function shuffle(items, random) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    const item = items[index]
    items[index] = items[swapIndex]
    items[swapIndex] = item
  }
  return items
}

function sortByRating(players) {
  return players.sort((a, b) => b.rating - a.rating)
}

function selectBalancedByRole(rolePlayers, count, indianFloor, random) {
  const primaryIndian = sortByRating(rolePlayers.filter((player) => !player.isReserve && !player.isOverseas))
  const primaryOverseas = sortByRating(rolePlayers.filter((player) => !player.isReserve && player.isOverseas))
  const reserveIndian = sortByRating(rolePlayers.filter((player) => player.isReserve && !player.isOverseas))
  const reserveOverseas = sortByRating(rolePlayers.filter((player) => player.isReserve && player.isOverseas))
  const primary = sortByRating([...primaryIndian, ...primaryOverseas])
  const reserves = sortByRating([...reserveIndian, ...reserveOverseas])
  const selected = []
  const selectedIds = new Set()
  const take = (pool, needed) => {
    for (const player of pool) {
      if (needed <= 0) break
      if (selectedIds.has(player.id)) continue
      selected.push(player)
      selectedIds.add(player.id)
      needed -= 1
    }
    return needed
  }
  const selectedCount = (isOverseas) => selected.filter((player) => player.isOverseas === isOverseas).length
  const indianTarget = Math.max(indianFloor, Math.round(count * 0.65))
  const overseasTarget = count - indianTarget

  const indianFloorRemaining = take(primaryIndian, indianFloor)
  if (indianFloorRemaining && take(reserveIndian, indianFloorRemaining)) {
    throw new Error('The player catalog cannot fill the requested Indian role floor.')
  }
  take(primaryIndian, Math.max(0, indianTarget - selectedCount(false)))
  take(primaryOverseas, Math.max(0, overseasTarget - selectedCount(true)))
  take(primary, count - selected.length)
  take(reserveIndian, Math.max(0, indianTarget - selectedCount(false)))
  take(reserveOverseas, Math.max(0, overseasTarget - selectedCount(true)))
  take(reserves, count - selected.length)

  const tiers = [
    shuffle(selected.filter((player) => player.rating >= 91), random),
    shuffle(selected.filter((player) => player.rating >= 87 && player.rating < 91), random),
    shuffle(selected.filter((player) => player.rating >= 83 && player.rating < 87), random),
    shuffle(selected.filter((player) => player.rating < 83), random),
  ]
  return tiers.flat()
}

export function getPlayerPool(memberCount, squadSize, random = Math.random) {
  const players = [...new Map(IPL_PLAYERS.map((player) => [player.id, player])).values()]
  if (!Number.isInteger(memberCount) || memberCount < 1) {
    throw new Error('A valid manager count is required to build the player pool.')
  }
  const rules = getSquadSizeRules(squadSize)
  const multiplier = Math.max(2, Math.ceil(memberCount * 1.4))
  const selected = []

  for (const role of ROLES) {
    const roleCount = rules.minRoleCount[role] * multiplier
    const rolePlayers = players.filter((player) => player.role === role)
    if (rolePlayers.length < roleCount) {
      throw new Error(`The player catalog cannot fill the requested ${role} pool.`)
    }
    selected.push(...selectBalancedByRole(
      rolePlayers,
      roleCount,
      memberCount * rules.minRoleCount[role],
      random,
    ))
  }
  const expectedPoolSize = ROLES.reduce((total, role) => total + rules.minRoleCount[role], 0) * multiplier
  if (selected.length !== expectedPoolSize) {
    throw new Error('The player catalog cannot fill the requested proportional auction pool.')
  }
  return shuffle(selected, random).map((player) => player.id)
}

export function managerSquad(manager) {
  return asList(manager?.squad).map((entry) => ({
    ...entry,
    player: PLAYER_BY_ID[entry.playerId],
  })).filter((entry) => entry.player)
}

export function missingMandatoryRoles(manager) {
  const roles = new Set(managerSquad(manager).map(({ player }) => player.role))
  return ROLES.filter((role) => !roles.has(role))
}

export function playerBidLockReason(manager, player, squadSize) {
  if (!manager || !player) return null
  const slotsLeft = Math.max(0, squadSize - managerSquad(manager).length)
  const missingRoles = missingMandatoryRoles(manager)
  if (slotsLeft <= missingRoles.length && !missingRoles.includes(player.role)) {
    return `Locked: Must fill ${missingRoles.join(' & ')} in remaining ${slotsLeft} slot(s)`
  }
  return null
}

export function maxPlayerBid(manager, player, squadSize) {
  if (!manager || !player) return 0
  const squad = managerSquad(manager)
  const overseasLimit = squadSize <= 5 ? 2 : 4
  if (squad.length >= squadSize) return 0
  if (playerBidLockReason(manager, player, squadSize)) return 0
  if (player.isOverseas && squad.filter(({ player: owned }) => owned.isOverseas).length >= overseasLimit) return 0
  const missingRoles = missingMandatoryRoles(manager)
  const mandatoryAfterThis = missingRoles.includes(player.role) ? missingRoles.length - 1 : missingRoles.length
  return Math.max(0, Number(manager.purse || 0) - mandatoryAfterThis)
}

export function canManagerBid(room, managerId, now = Date.now()) {
  const manager = room?.managers?.[managerId]
  if (!manager || !room || !room.bidEndsAt || room.bidEndsAt <= now) return false
  if (room.rtmPhase) return false
  if (room.phase === 'franchises') return !manager.teamId && room.currentBidder !== managerId && manager.purse >= room.currentBid + 0.5
  if (!['players', 'unsold'].includes(room.phase) || !room.currentPlayerId || room.currentBidder === managerId) return false
  const player = PLAYER_BY_ID[room.currentPlayerId]
  const limit = maxPlayerBid(manager, player, getSquadSize(room))
  return Boolean(player && room.currentBid + 0.5 <= limit)
}

function openNextPlayer(room, nextIndex, now, pool = room.playerPool) {
  const playerId = pool[nextIndex]
  room.itemIndex = nextIndex
  room.currentPlayerId = playerId || null
  room.currentBid = playerId ? PLAYER_BY_ID[playerId]?.basePrice || 0.5 : 0
  room.currentBidder = null
  room.bidEndsAt = playerId ? now + getTimerDuration(room) * 1000 : null
  room.rtmPhase = null
  room.rtmOwnerId = null
  room.rtmOriginalBidder = null
}

export function startPlayersPhase(room, now = Date.now()) {
  normalizeRoomState(room)
  room.phase = 'players'
  room.unsoldRoundStartsAt = null
  room.resultsAvailableAt = null
  if (!room.playerPool.length) room.playerPool = getPlayerPool(Object.keys(room.managers).length, getSquadSize(room))
  room.itemIndex = 0
  room.currentPlayerId = room.playerPool[0] || null
  room.currentBid = room.currentPlayerId ? PLAYER_BY_ID[room.currentPlayerId]?.basePrice || 0.5 : 0
  room.currentBidder = null
  room.rtmPhase = null
  room.rtmOwnerId = null
  room.rtmOriginalBidder = null
  room.bidEndsAt = room.currentPlayerId ? now + getTimerDuration(room) * 1000 : null
}

function setAuctionEvent(room, now, sold) {
  const phase = room.phase
  const itemId = phase === 'franchises' ? room.currentTeamId : room.currentPlayerId
  const team = phase === 'franchises' ? franchiseById(itemId) : null
  const player = phase === 'franchises' ? null : PLAYER_BY_ID[itemId]
  const winner = sold ? room.managers[room.currentBidder] : null
  room.lastAuctionEvent = {
    id: `${phase}:${room.itemIndex}:${room.bidEndsAt || now}`,
    phase,
    itemId: itemId || null,
    itemName: team?.name || player?.name || 'Unknown item',
    sold: Boolean(winner),
    buyerId: winner?.id || null,
    buyerName: winner?.name || null,
    price: winner ? Number(room.currentBid || 0) : null,
    closedAt: now,
  }
}

function startUnsoldRound(room, now) {
  room.phase = 'unsold'
  room.unsoldPool = [...room.unsoldPlayers]
  room.itemIndex = 0
  room.currentPlayerId = room.unsoldPool[0] || null
  room.currentBid = room.currentPlayerId ? PLAYER_BY_ID[room.currentPlayerId]?.basePrice || 0.5 : 0
  room.currentBidder = null
  room.unsoldRoundStartsAt = now + 3500
  room.bidEndsAt = null
  room.rtmPhase = null
  room.rtmOwnerId = null
  room.rtmOriginalBidder = null
}

function startResultsTransition(room, now) {
  room.phase = 'results-transition'
  room.currentPlayerId = null
  room.currentBidder = null
  room.bidEndsAt = null
  room.unsoldRoundStartsAt = null
  room.rtmPhase = null
  room.rtmOwnerId = null
  room.rtmOriginalBidder = null
  room.resultsAvailableAt = now + 2000
}

function rtmManagerCanTakePlayer(manager, player, bid, squadSize, requireCard = true) {
  if (!manager || (requireCard && manager.rtmRemaining !== 1) || Number(manager.purse || 0) < bid) return false
  const squad = managerSquad(manager)
  if (squad.length >= squadSize) return false
  if (player.isOverseas && squad.filter(({ player: owned }) => owned.isOverseas).length >= 4) return false
  return true
}

function openNextAfterPlayer(room, now, isUnsoldRound) {
  const allFull = Object.values(room.managers).every((manager) => asList(manager.squad).length >= room.squadSize)
  const nextIndex = room.itemIndex + 1
  const activePool = isUnsoldRound ? room.unsoldPool : room.playerPool
  if (allFull || nextIndex >= activePool.length) {
    if (!isUnsoldRound && !allFull && room.unsoldPlayers.length > 0) {
      startUnsoldRound(room, now)
      return
    }
    startResultsTransition(room, now)
    return
  }
  openNextPlayer(room, nextIndex, now, activePool)
}

function closePlayerAuction(room, now, winnerId, price, isRtmResolved = false) {
  const isUnsoldRound = room.phase === 'unsold'
  const player = PLAYER_BY_ID[room.currentPlayerId]
  const winner = room.managers[winnerId]
  const canSell = winner && player && (
    isRtmResolved
      ? rtmManagerCanTakePlayer(winner, player, price, room.squadSize, false)
      : maxPlayerBid(winner, player, room.squadSize) >= price
  )
  room.currentBidder = canSell ? winnerId : null
  room.currentBid = price
  room.rtmPhase = null
  room.rtmOwnerId = null
  room.rtmOriginalBidder = null
  if (canSell) {
    winner.purse = Number((Number(winner.purse || 0) - price).toFixed(2))
    winner.squad = [...asList(winner.squad), { playerId: player.id, price }]
    setAuctionEvent(room, now, true)
  } else {
    setAuctionEvent(room, now, false)
    if (!isUnsoldRound && room.currentPlayerId && !room.unsoldPlayers.includes(room.currentPlayerId)) {
      room.unsoldPlayers.push(room.currentPlayerId)
    }
  }
  openNextAfterPlayer(room, now, isUnsoldRound)
}

export function advanceAuction(room, now = Date.now()) {
  normalizeRoomState(room)
  if (!['franchises', 'players', 'unsold'].includes(room.phase)) return

  if (room.rtmPhase === 'COUNTER') {
    room.rtmPhase = 'MATCH'
    room.bidEndsAt = now + 6000
    return
  }
  if (room.rtmPhase === 'OFFER' || room.rtmPhase === 'MATCH') {
    closePlayerAuction(room, now, room.rtmOriginalBidder, room.currentBid, room.rtmPhase === 'MATCH')
    return
  }

  const currentManager = room.managers[room.currentBidder]
  const currentPlayer = PLAYER_BY_ID[room.currentPlayerId]
  const canSellFranchise = room.phase === 'franchises'
    && Boolean(currentManager && room.currentTeamId && !currentManager.teamId && currentManager.purse >= room.currentBid)
  const canSellPlayer = ['players', 'unsold'].includes(room.phase)
    && Boolean(currentManager && currentPlayer && maxPlayerBid(currentManager, currentPlayer, room.squadSize) >= room.currentBid)
  const sold = room.phase === 'franchises' ? canSellFranchise : canSellPlayer

  if (room.phase === 'franchises') {
    setAuctionEvent(room, now, sold)
    if (canSellFranchise) {
      currentManager.purse = Number((Number(currentManager.purse || 0) - room.currentBid).toFixed(2))
      currentManager.teamId = room.currentTeamId
      currentManager.teamCode = franchiseById(room.currentTeamId)?.short || null
      currentManager.teamPrice = room.currentBid
      room.teams[room.currentTeamId] = { ownerId: room.currentBidder, price: room.currentBid }
    }
    const allHaveTeams = Object.values(room.managers).every((manager) => manager.teamId)
    if (allHaveTeams || room.itemIndex + 1 >= room.teamPool.length) {
      startPlayersPhase(room, now)
      return
    }
    const nextIndex = room.itemIndex + 1
    room.itemIndex = nextIndex
    room.currentTeamId = room.teamPool[nextIndex]
    room.currentBid = 0.5
    room.currentBidder = null
    room.bidEndsAt = now + getTimerDuration(room) * 1000
    return
  }

  const isUnsoldRound = room.phase === 'unsold'
  if (canSellPlayer && currentPlayer.rtmTeam) {
    const rtmOwner = Object.entries(room.managers).find(([id, candidate]) => (
      id !== room.currentBidder
      && candidate.teamCode === currentPlayer.rtmTeam
      && rtmManagerCanTakePlayer(candidate, currentPlayer, room.currentBid, room.squadSize)
    ))
    if (rtmOwner) {
      room.rtmPhase = 'OFFER'
      room.rtmOwnerId = rtmOwner[0]
      room.rtmOriginalBidder = room.currentBidder
      room.bidEndsAt = now + 6000
      return
    }
  }
  setAuctionEvent(room, now, sold)
  if (canSellPlayer) {
    currentManager.purse = Number((Number(currentManager.purse || 0) - room.currentBid).toFixed(2))
    currentManager.squad = [...asList(currentManager.squad), { playerId: currentPlayer.id, price: room.currentBid }]
  } else if (!isUnsoldRound && room.currentPlayerId && !room.unsoldPlayers.includes(room.currentPlayerId)) {
    room.unsoldPlayers.push(room.currentPlayerId)
  }

  openNextAfterPlayer(room, now, isUnsoldRound)
}

export function applyRtmAction(room, managerId, action, increment = 0, now = Date.now()) {
  normalizeRoomState(room)
  const player = PLAYER_BY_ID[room.currentPlayerId]
  const owner = room.managers[room.rtmOwnerId]
  const originalBidder = room.managers[room.rtmOriginalBidder]
  if (!player || !room.bidEndsAt || room.bidEndsAt <= now) return false

  if (action === 'claim') {
    if (
      room.rtmPhase !== 'OFFER'
      || room.rtmOwnerId !== managerId
      || owner?.teamCode !== player.rtmTeam
      || !rtmManagerCanTakePlayer(owner, player, room.currentBid, room.squadSize)
    ) return false
    room.rtmPhase = 'COUNTER'
    room.bidEndsAt = now + 6000
    return true
  }

  if (action === 'counter') {
    if (
      room.rtmPhase !== 'COUNTER'
      || room.rtmOriginalBidder !== managerId
      || ![0, 1, 2, 5].includes(increment)
      || !originalBidder
    ) return false
    const nextBid = Number((Number(room.currentBid || 0) + increment).toFixed(2))
    if (nextBid > Number(originalBidder.purse || 0)) return false
    room.currentBid = nextBid
    room.rtmPhase = 'MATCH'
    room.bidEndsAt = now + 6000
    return true
  }

  if (action === 'match') {
    if (
      room.rtmPhase !== 'MATCH'
      || room.rtmOwnerId !== managerId
      || owner?.teamCode !== player.rtmTeam
      || owner.rtmRemaining !== 1
      || !rtmManagerCanTakePlayer(owner, player, room.currentBid, room.squadSize)
    ) return false
    owner.rtmRemaining = 0
    closePlayerAuction(room, now, managerId, room.currentBid, true)
    return true
  }

  if (action === 'pass') {
    if (room.rtmPhase !== 'MATCH' || room.rtmOwnerId !== managerId) return false
    closePlayerAuction(room, now, room.rtmOriginalBidder, room.currentBid, true)
    return true
  }

  return false
}

function selectPlayingXI(manager, squadSize) {
  const maxOverseas = 4
  const xiLimit = Math.min(11, squadSize)
  const selected = []
  for (const player of managerSquad(manager)
    .map((entry) => ({ ...entry.player, price: entry.price }))
    .sort((a, b) => b.rating - a.rating)) {
    if (selected.length >= xiLimit) break
    if (player.isOverseas && selected.filter((item) => item.isOverseas).length >= maxOverseas) continue
    selected.push(player)
  }
  return selected
}

export function scoreManager(manager, squadSize = DEFAULT_SETTINGS.squadSize) {
  const rules = getSquadSizeRules(squadSize)
  const xi = selectPlayingXI(manager, squadSize)
  const squad = managerSquad(manager)
  const roleCounts = Object.fromEntries(ROLES.map((role) => [role, squad.filter(({ player }) => player.role === role).length]))
  const missingRoles = ROLES.filter((role) => roleCounts[role] === 0)
  const xiAverageRating = xi.length
    ? xi.reduce((sum, player) => sum + Number(player.rating || 0), 0) / xi.length
    : 0
  const playerRatingScore = Number(Math.min(70, xiAverageRating * 0.7).toFixed(2))
  const overseasCount = squad.filter(({ player }) => player.isOverseas).length
  const targetBalanceScore = rules.balanceTargets.reduce((bestScore, target) => {
    const roleDeviation = ROLES.reduce(
      (deviation, role) => deviation + Math.abs(roleCounts[role] - target[role]),
      0,
    )
    return Math.max(bestScore, 25 - roleDeviation * rules.penaltyPerSlot)
  }, 0)
  const balanceScore = Number(Math.max(0, Math.min(
    25,
    targetBalanceScore
      - (roleCounts.WK === 0 || roleCounts.AR === 0 ? 4 : 0)
      - Math.max(0, squadSize - squad.length) * 5
      - Math.max(0, overseasCount - rules.maxOverseas) * 6,
  )).toFixed(2))
  const totalSpent = Number(manager.teamPrice || 0)
    + squad.reduce((sum, { price }) => sum + Number(price || 0), 0)
  const averageSpendPerPlayer = totalSpent / Math.max(1, squad.length + (manager.teamPrice ? 1 : 0))
  const auctionEfficiencyScore = Number(Math.max(0, Math.min(
    5,
    xiAverageRating / Math.max(1, averageSpendPerPlayer) / 20 * 5,
  )).toFixed(2))
  const bestSteal = squad
    .map(({ player, price }) => ({ player, price, value: player.rating / Math.max(0.5, price) }))
    .sort((a, b) => b.value - a.value)[0]
  const mvp = [...xi].sort((a, b) => (b.rating + b.runs / 1000 + b.wickets / 30) - (a.rating + a.runs / 1000 + a.wickets / 30))[0]
  const marqueeRatings = squad.map(({ player }) => Number(player.rating || 0)).sort((a, b) => b - a)
  const total = Number((playerRatingScore + balanceScore + auctionEfficiencyScore).toFixed(2))
  return {
    xi,
    xiAverageRating,
    missingRoles,
    playerRatingScore,
    balanceScore,
    auctionEfficiencyScore,
    marqueeRatings,
    remainingPurse: Number(manager.purse || 0),
    total,
    bestSteal,
    mvp,
  }
}

function compareStarPower(a, b) {
  for (let index = 0; index < 2; index += 1) {
    const ratingDifference = Number(b.score.marqueeRatings[index] || 0) - Number(a.score.marqueeRatings[index] || 0)
    if (ratingDifference) return ratingDifference
  }
  return b.score.remainingPurse - a.score.remainingPurse
}

export function getLeaderboard(room) {
  const squadSize = getSquadSize(room)
  const ranked = Object.entries(room.managers || {})
    .map(([id, manager]) => ({ id, manager, score: scoreManager(manager, squadSize) }))
    .sort((a, b) => b.score.total - a.score.total)
  const leaderboard = []
  while (ranked.length) {
    const leadingScore = ranked[0].score.total
    const closeScores = ranked.filter((entry) => Math.abs(leadingScore - entry.score.total) < 0.001)
    closeScores.sort((a, b) => compareStarPower(a, b)
      || a.manager.name.localeCompare(b.manager.name)
      || a.id.localeCompare(b.id))
    leaderboard.push(...closeScores)
    const closeIds = new Set(closeScores.map((entry) => entry.id))
    for (let index = ranked.length - 1; index >= 0; index -= 1) {
      if (closeIds.has(ranked[index].id)) ranked.splice(index, 1)
    }
  }
  return leaderboard
}

export function franchiseById(id) {
  return IPL_TEAMS.find((team) => team.id === id)
}
