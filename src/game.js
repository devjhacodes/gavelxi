import { IPL_PLAYERS, PLAYER_BY_ID } from './data/iplPlayers.js'
import { IPL_TEAMS } from './data/iplTeams.js'

export const DEFAULT_SETTINGS = { purse: 150, squadSize: 15, timerDuration: 15 }
export const ROLES = ['BAT', 'BOWL', 'WK', 'AR']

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

function getTimerDuration(room) {
  return Number(room?.timerDuration || room?.settings?.timerDuration || DEFAULT_SETTINGS.timerDuration)
}

function getSquadSize(room) {
  return Number(room?.squadSize || room?.settings?.squadSize || DEFAULT_SETTINGS.squadSize)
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
  Object.values(room.managers).forEach((manager) => {
    if (!manager || typeof manager !== 'object') return
    manager.squad = asList(manager.squad)
    manager.bids = asRecord(manager.bids)
  })
  room.teams = asRecord(room.teams)
  room.soldTeams = asRecord(room.soldTeams)
  room.soldFranchises = asRecord(room.soldFranchises)
  room.soldPlayers = asRecord(room.soldPlayers)
  room.bids = asRecord(room.bids)
  room.teamOrder = asList(room.teamOrder)
  room.teamPool = asList(room.teamPool)
  if (!room.teamPool.length) room.teamPool = room.teamOrder.length ? [...room.teamOrder] : IPL_TEAMS.map((team) => team.id)
  room.teamOrder = [...room.teamPool]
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

function drawRoleBalanced(source, count, random) {
  const grouped = Object.fromEntries(ROLES.map((role) => [role, []]))
  source.forEach((player) => grouped[player.role].push(player))
  Object.values(grouped).forEach((list) => shuffle(list, random))
  const selected = []
  while (selected.length < count) {
    let added = false
    for (const role of ROLES) {
      if (selected.length >= count) break
      const next = grouped[role].pop()
      if (next) {
        selected.push(next)
        added = true
      }
    }
    if (!added) break
  }
  return selected
}

export function getPlayerPool(size, memberCount, random = Math.random) {
  const players = [...new Map(IPL_PLAYERS.map((player) => [player.id, player])).values()]
  if (!Number.isInteger(memberCount) || memberCount < 1) {
    throw new Error('A valid manager count is required to build the player pool.')
  }
  const minimumIndianPerRole = memberCount + 1
  const minimumIndianCount = ROLES.length * minimumIndianPerRole
  const targetIndianCount = Math.max(minimumIndianCount, Math.round(size * 0.65))
  const targetOverseasCount = size - targetIndianCount
  if (!Number.isInteger(size) || size < minimumIndianCount || size > players.length) {
    throw new Error(`Cannot build a ${size}-player pool with at least ${minimumIndianPerRole} Indian players in each role.`)
  }

  const groupedIndian = Object.fromEntries(ROLES.map((role) => [role, []]))
  players.filter((player) => !player.isOverseas).forEach((player) => groupedIndian[player.role].push(player))
  for (const role of ROLES) {
    if (groupedIndian[role].length < minimumIndianPerRole) {
      throw new Error(`The player catalog has fewer than ${minimumIndianPerRole} Indian ${role} players.`)
    }
  }

  const indianPlayers = players.filter((player) => !player.isOverseas)
  const overseasPlayers = players.filter((player) => player.isOverseas)
  if (targetIndianCount > indianPlayers.length || targetOverseasCount > overseasPlayers.length) {
    throw new Error('The player catalog cannot meet the requested Indian/overseas pool balance.')
  }

  const legendPool = players.filter((player) => player.isLegend)
  const requiredLegends = Math.ceil(legendPool.length / 2)
  const selected = []
  const selectedIds = new Set()
  for (const role of ROLES) {
    const rolePlayers = shuffle([...groupedIndian[role]], random)
    const roleLegends = rolePlayers.filter((player) => player.isLegend)
    const roleOthers = rolePlayers.filter((player) => !player.isLegend)
    const roleSelection = [...roleLegends, ...roleOthers].slice(0, minimumIndianPerRole)
    selected.push(...roleSelection)
    roleSelection.forEach((player) => selectedIds.add(player.id))
  }

  const selectedLegendCount = () => selected.filter((player) => player.isLegend).length
  let legendSlotsNeeded = Math.max(0, requiredLegends - selectedLegendCount())
  const remainingOverseasLegends = overseasPlayers.filter((player) => player.isLegend)
  const additionalOverseasLegends = drawRoleBalanced(
    remainingOverseasLegends,
    Math.min(legendSlotsNeeded, targetOverseasCount, remainingOverseasLegends.length),
    random,
  )
  selected.push(...additionalOverseasLegends)
  additionalOverseasLegends.forEach((player) => selectedIds.add(player.id))
  legendSlotsNeeded -= additionalOverseasLegends.length

  const remainingIndianSlots = targetIndianCount - selected.filter((player) => !player.isOverseas).length
  const remainingIndianLegends = indianPlayers.filter((player) => player.isLegend && !selectedIds.has(player.id))
  const additionalIndianLegends = drawRoleBalanced(
    remainingIndianLegends,
    Math.min(legendSlotsNeeded, remainingIndianSlots, remainingIndianLegends.length),
    random,
  )
  selected.push(...additionalIndianLegends)
  additionalIndianLegends.forEach((player) => selectedIds.add(player.id))
  legendSlotsNeeded -= additionalIndianLegends.length

  const remainingIndian = drawRoleBalanced(
    indianPlayers.filter((player) => !selectedIds.has(player.id)),
    targetIndianCount - selected.filter((player) => !player.isOverseas).length,
    random,
  )
  const remainingOverseas = drawRoleBalanced(
    overseasPlayers.filter((player) => !selectedIds.has(player.id)),
    targetOverseasCount - selected.filter((player) => player.isOverseas).length,
    random,
  )
  if (
    legendSlotsNeeded > 0
    || selectedLegendCount() < requiredLegends
    || selected.length + remainingIndian.length + remainingOverseas.length !== size
  ) {
    throw new Error(`The player catalog cannot fill the requested ${size}-player pool.`)
  }
  return shuffle([...selected, ...remainingIndian, ...remainingOverseas], random).map((player) => player.id)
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
}

function auctionPoolSize(room) {
  return (getSquadSize(room) + 4) * Object.keys(room.managers).length
}

export function startPlayersPhase(room, now = Date.now()) {
  normalizeRoomState(room)
  room.phase = 'players'
  room.unsoldRoundStartsAt = null
  room.resultsAvailableAt = null
  if (!room.playerPool.length) room.playerPool = getPlayerPool(auctionPoolSize(room), Object.keys(room.managers).length)
  room.itemIndex = 0
  room.currentPlayerId = room.playerPool[0] || null
  room.currentBid = room.currentPlayerId ? PLAYER_BY_ID[room.currentPlayerId]?.basePrice || 0.5 : 0
  room.currentBidder = null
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
}

function startResultsTransition(room, now) {
  room.phase = 'results-transition'
  room.currentPlayerId = null
  room.currentBidder = null
  room.bidEndsAt = null
  room.unsoldRoundStartsAt = null
  room.resultsAvailableAt = now + 2000
}

export function advanceAuction(room, now = Date.now()) {
  normalizeRoomState(room)
  if (!['franchises', 'players', 'unsold'].includes(room.phase)) return

  const currentManager = room.managers[room.currentBidder]
  const currentPlayer = PLAYER_BY_ID[room.currentPlayerId]
  const canSellFranchise = room.phase === 'franchises'
    && Boolean(currentManager && room.currentTeamId && !currentManager.teamId && currentManager.purse >= room.currentBid)
  const canSellPlayer = ['players', 'unsold'].includes(room.phase)
    && Boolean(currentManager && currentPlayer && maxPlayerBid(currentManager, currentPlayer, room.squadSize) >= room.currentBid)
  const sold = room.phase === 'franchises' ? canSellFranchise : canSellPlayer
  setAuctionEvent(room, now, sold)

  if (room.phase === 'franchises') {
    if (canSellFranchise) {
      currentManager.purse = Number((Number(currentManager.purse || 0) - room.currentBid).toFixed(2))
      currentManager.teamId = room.currentTeamId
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
  if (canSellPlayer) {
    currentManager.purse = Number((Number(currentManager.purse || 0) - room.currentBid).toFixed(2))
    currentManager.squad = [...asList(currentManager.squad), { playerId: currentPlayer.id, price: room.currentBid }]
  } else if (!isUnsoldRound && room.currentPlayerId && !room.unsoldPlayers.includes(room.currentPlayerId)) {
    room.unsoldPlayers.push(room.currentPlayerId)
  }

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

function selectPlayingXI(manager, squadSize) {
  const players = managerSquad(manager).map((entry) => ({ ...entry.player, price: entry.price }))
  const overseasLimit = squadSize <= 5 ? 2 : 4
  const selected = []
  const overseasCount = () => selected.filter((player) => player.isOverseas).length
  const takeBest = (filter) => {
    const candidate = players
      .filter((player) => !selected.some((item) => item.id === player.id) && filter(player))
      .sort((a, b) => b.rating - a.rating)[0]
    if (candidate && (!candidate.isOverseas || overseasCount() < overseasLimit)) selected.push(candidate)
  }
  ROLES.forEach((role) => takeBest((player) => player.role === role))
  players.sort((a, b) => b.rating - a.rating)
  for (const player of players) {
    if (selected.length >= 11) break
    if (!selected.some((item) => item.id === player.id) && (!player.isOverseas || overseasCount() < overseasLimit)) selected.push(player)
  }
  return selected
}

export function scoreManager(manager, squadSize = DEFAULT_SETTINGS.squadSize) {
  const xi = selectPlayingXI(manager, squadSize)
  const squad = managerSquad(manager)
  const roleSet = new Set(xi.map((player) => player.role))
  const missingRoles = ROLES.filter((role) => !roleSet.has(role))
  const playerRatingScore = Number(Math.min(
    70,
    xi.reduce((sum, player) => sum + Number(player.rating || 0), 0) / Math.max(1, squadSize) * 0.7,
  ).toFixed(2))
  const bowlers = xi.filter((player) => player.role === 'BOWL' || player.role === 'AR').length
  const overseasLimit = squadSize <= 5 ? 2 : 4
  const overseasCount = squad.filter(({ player }) => player.isOverseas).length
  const balanceScore = (missingRoles.length === 0 ? 12 : 0)
    + (bowlers >= 4 ? 6 : 0)
    + (squad.length >= squadSize ? 4 : 0)
    + (overseasCount <= overseasLimit ? 3 : 0)
  const bestSteal = squad
    .map(({ player, price }) => ({ player, price, value: player.rating / Math.max(0.5, price) }))
    .sort((a, b) => b.value - a.value)[0]
  const mvp = [...xi].sort((a, b) => (b.rating + b.runs / 1000 + b.wickets / 30) - (a.rating + a.runs / 1000 + a.wickets / 30))[0]
  const franchiseLegacyBonus = Math.min(5, franchiseById(manager.teamId)?.titles || 0)
  const total = Number((playerRatingScore + balanceScore + franchiseLegacyBonus).toFixed(2))
  return {
    xi,
    missingRoles,
    playerRatingScore,
    balanceScore,
    franchiseLegacyBonus,
    total,
    bestSteal,
    mvp,
    bowlers,
  }
}

export function getLeaderboard(room) {
  const squadSize = getSquadSize(room)
  return Object.entries(room.managers || {})
    .map(([id, manager]) => ({ id, manager, score: scoreManager(manager, squadSize) }))
    .sort((a, b) => b.score.total - a.score.total
      || a.manager.name.localeCompare(b.manager.name)
      || a.id.localeCompare(b.id))
}

export function franchiseById(id) {
  return IPL_TEAMS.find((team) => team.id === id)
}
