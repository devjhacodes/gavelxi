import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight, Check, Clipboard, Crown, Gavel,
  Sparkles, Trophy, Users, X,
} from 'lucide-react'
import { get, onValue, ref, runTransaction } from 'firebase/database'
import { db } from './firebase'
import { IPL_PLAYERS, PLAYER_BY_ID } from './data/iplPlayers'
import { IPL_TEAMS } from './data/iplTeams'
import { simulateSeason } from './utils/simulateSeason'
import {
  advanceAuction, applyRtmAction, canManagerBid, DEFAULT_SETTINGS, franchiseById, getLeaderboard,
  getPlayerPool, managerSquad, maxPlayerBid, missingMandatoryRoles, normalizeRoomState,
  playerBidLockReason,
} from './game'
import './App.css'

const ROOM_ROOT = 'ipl-mega-auction/rooms'
const ACTIVE_SESSION_KEY = 'ipl-mega-active-session'
const LIVE_QUICK_BIDS = [1, 2, 5]
const money = (value) => `${Number(Number(value || 0).toFixed(2))} Cr`
const createId = () => globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 18) || `m${Math.random().toString(36).slice(2, 14)}`
const playerLabel = (player) => player?.name || 'Unknown player'

function readSavedSession() {
  for (const storage of [sessionStorage, localStorage]) {
    try {
      const saved = JSON.parse(storage.getItem(ACTIVE_SESSION_KEY) || 'null')
      if (saved?.roomCode && saved?.managerId && saved?.managerName) return saved
    } catch (reason) {
      console.error('Could not read the saved auction session.', reason)
    }
  }
  return null
}

function shuffleArray(items) {
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }
  return shuffled
}

function shufflePlayerPool(items) {
  return shuffleArray(shuffleArray(shuffleArray(items)))
}

function getManagerId(savedSession) {
  let id = sessionStorage.getItem('ipl-mega-manager-id') || savedSession?.managerId
  if (!id) {
    id = createId()
  }
  sessionStorage.setItem('ipl-mega-manager-id', id)
  return id
}

function saveActiveSession(roomCode, managerId, managerName) {
  const saved = JSON.stringify({ roomCode, managerId, managerName })
  sessionStorage.setItem(ACTIVE_SESSION_KEY, saved)
  localStorage.setItem(ACTIVE_SESSION_KEY, saved)
  sessionStorage.setItem('ipl-mega-manager-id', managerId)
}

function clearActiveSession() {
  sessionStorage.removeItem(ACTIVE_SESSION_KEY)
  localStorage.removeItem(ACTIVE_SESSION_KEY)
}

function makeRoom(managerId, managerName) {
  return {
    status: 'lobby',
    hostId: managerId,
    createdAt: Date.now(),
    settings: { ...DEFAULT_SETTINGS },
    timerDuration: DEFAULT_SETTINGS.timerDuration,
    squadSize: DEFAULT_SETTINGS.squadSize,
    managers: {
      [managerId]: { id: managerId, name: managerName, purse: DEFAULT_SETTINGS.purse, teamId: null, teamCode: null, teamPrice: 0, rtmRemaining: 1, squad: [] },
    },
    phase: 'lobby',
    teams: {},
    teamPool: [],
    teamOrder: IPL_TEAMS.map((team) => team.id),
    itemIndex: 0,
    currentTeamId: null,
    currentPlayerId: null,
    currentBid: 0,
    currentBidder: null,
    bidEndsAt: null,
    rtmPhase: null,
    rtmOwnerId: null,
    rtmOriginalBidder: null,
    playerPool: [],
    unsoldPlayers: [],
    unsoldPool: [],
  }
}

function App() {
  const [savedSession] = useState(readSavedSession)
  const [managerName, setManagerName] = useState(() => savedSession?.managerName || '')
  const [roomCode, setRoomCode] = useState(() => (
    new URLSearchParams(window.location.search).get('room')?.replace(/\s+/g, '').toUpperCase()
    || savedSession?.roomCode
    || ''
  ))
  const [managerId, setManagerId] = useState(() => getManagerId(savedSession))
  const [room, setRoom] = useState(null)
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [isBidding, setIsBidding] = useState(false)
  const [notice, setNotice] = useState('')
  const [clockNow, setClockNow] = useState(() => Date.now())
  const [serverOffset, setServerOffset] = useState(0)
  const [copyDone, setCopyDone] = useState(false)
  const [auctionStamp, setAuctionStamp] = useState(null)
  const [blockOpened, setBlockOpened] = useState(null)
  const actionLock = useRef(false)
  const serverOffsetRef = useRef(0)
  const observedBlockKey = useRef('')
  const autoReconnectAttempted = useRef(false)
  const pendingFinalizations = useRef(new Set())
  const completedFinalizations = useRef(new Set())
  const lastSeenAuctionEvent = useRef(null)
  const hasObservedAuctionSnapshot = useRef(false)
  const manager = room?.managers?.[managerId]
  const isHost = room?.hostId === managerId
  const members = Object.values(room?.managers || {})
  const activeTeam = IPL_TEAMS.find((team) => team.id === room?.currentTeamId)
  const activePlayer = PLAYER_BY_ID[room?.currentPlayerId]
  const currentBidderName = room?.managers?.[room?.currentBidder]?.name
  const squadSize = room?.squadSize || room?.settings?.squadSize || DEFAULT_SETTINGS.squadSize
  const auctionPool = room?.phase === 'franchises'
    ? room?.teamPool || []
    : room?.phase === 'unsold'
      ? room?.unsoldPool || []
      : room?.playerPool || []
  const mySquad = useMemo(() => managerSquad(manager), [manager])
  const myTeam = franchiseById(manager?.teamId)
  const playerLockReason = ['players', 'unsold'].includes(room?.phase)
    ? playerBidLockReason(manager, activePlayer, squadSize)
    : null
  const leaderboard = useMemo(() => room?.phase === 'results' ? getLeaderboard(room) : [], [room])
  const season = useMemo(() => room?.phase === 'results' ? simulateSeason(room, leaderboard) : null, [leaderboard, room])
  const serverNow = clockNow + serverOffset
  const secondsLeft = room?.bidEndsAt ? Math.max(0, Math.ceil((room.bidEndsAt - serverNow) / 1000)) : 0
  const isUnsoldRound = room?.phase === 'unsold'
  const roundPool = isUnsoldRound ? room?.unsoldPool || [] : room?.playerPool || []
  const playersRemaining = Math.max(0, roundPool.length - room?.itemIndex - 1)
  const roundProgress = roundPool.length
    ? Math.min(100, ((room?.itemIndex + 1) / roundPool.length) * 100)
    : 0
  const totalOpenSlots = members.reduce(
    (total, entry) => total + Math.max(0, squadSize - managerSquad(entry).length),
    0,
  )
  const showUnsoldTransition = isUnsoldRound && Boolean(room?.unsoldRoundStartsAt) && !room?.bidEndsAt
  const showResultsTransition = room?.phase === 'results-transition'
  const isLiveAuction = ['franchises', 'players', 'unsold'].includes(room?.phase)
  const blockKey = ['franchises', 'players', 'unsold'].includes(room?.phase)
    ? `${room.phase}:${room.itemIndex}:${room.currentTeamId || room.currentPlayerId || ''}`
    : ''
  const isBlockOpening = Boolean(blockKey && (
    blockOpened?.key !== blockKey || serverNow < blockOpened.until
  ))
  const bidDisabled = isBidding || isBlockOpening || room?.currentBidder === managerId
    || !canManagerBid(room, managerId, serverNow)

  const reportError = (reason) => {
    console.error(reason)
    setError(reason?.message || 'Something went wrong. Please try again.')
  }

  useEffect(() => {
    const unsubscribe = onValue(ref(db, '.info/serverTimeOffset'), (snapshot) => {
      const offset = Number(snapshot.val())
      if (!Number.isFinite(offset)) return
      serverOffsetRef.current = offset
      setServerOffset(offset)
    }, reportError)
    return unsubscribe
  }, [])

  const finalizeCurrentItem = useCallback(async (target, force = false) => {
    const key = `${roomCode}:${target.phase}:${target.itemIndex}:${target.bidEndsAt}`
    if (completedFinalizations.current.has(key)) return true
    if (pendingFinalizations.current.has(key)) return false
    pendingFinalizations.current.add(key)
    try {
      const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
        if (!current) return
        const state = normalizeRoomState(current)
        if (state.phase !== target.phase || state.itemIndex !== target.itemIndex) return
        if (!force && Number(state.bidEndsAt) !== Number(target.bidEndsAt)) return
        const now = Date.now() + serverOffset
        if (!force && (!state.bidEndsAt || state.bidEndsAt > now)) return
        advanceAuction(state, now)
        return state
      })
      if (result.committed) {
        completedFinalizations.current.add(key)
        return true
      }
      const latest = result.snapshot.val()
      if (!latest) {
        setError('This room is no longer available.')
        completedFinalizations.current.add(key)
        return true
      }
      const latestState = normalizeRoomState(latest)
      const targetChanged = latestState.phase !== target.phase
        || latestState.itemIndex !== target.itemIndex
        || (!force && Number(latestState.bidEndsAt) !== Number(target.bidEndsAt))
      if (targetChanged) completedFinalizations.current.add(key)
      return targetChanged
    } catch (reason) {
      console.error(reason)
      setError(reason?.message || 'Could not advance the auction. Retrying…')
      return false
    } finally {
      pendingFinalizations.current.delete(key)
    }
  }, [roomCode, serverOffset])

  useEffect(() => {
    if (!auctionStamp) return undefined
    const timeout = window.setTimeout(() => setAuctionStamp(null), 2000)
    return () => window.clearTimeout(timeout)
  }, [auctionStamp])

  useEffect(() => {
    if (!joined || !roomCode) return undefined
    const roomRef = ref(db, `${ROOM_ROOT}/${roomCode}`)
    const unsubscribe = onValue(roomRef, (snapshot) => {
      const data = snapshot.val()
      if (!data) {
        setRoom(null)
        setJoined(false)
        setError('This room no longer exists. Check the invite code and try again.')
        return
      }
      const state = normalizeRoomState(data)
      const currentBlockKey = ['franchises', 'players', 'unsold'].includes(state.phase)
        ? `${state.phase}:${state.itemIndex}:${state.currentTeamId || state.currentPlayerId || ''}`
        : ''
      if (currentBlockKey !== observedBlockKey.current) {
        observedBlockKey.current = currentBlockKey
        setBlockOpened(currentBlockKey
          ? { key: currentBlockKey, until: Date.now() + serverOffsetRef.current + 1200 }
          : null)
      }
      const eventId = state.lastAuctionEvent?.id
      if (eventId && eventId !== lastSeenAuctionEvent.current) {
        if (hasObservedAuctionSnapshot.current) setAuctionStamp(state.lastAuctionEvent)
        lastSeenAuctionEvent.current = eventId
      }
      hasObservedAuctionSnapshot.current = true
      setRoom(state)
      setError('')
    }, reportError)
    return unsubscribe
  }, [joined, roomCode])

  useEffect(() => {
    if (!joined || !room?.bidEndsAt || !['franchises', 'players', 'unsold'].includes(room.phase)) return undefined
    let timeout
    let active = true
    const target = {
      phase: room.phase,
      itemIndex: room.itemIndex,
      bidEndsAt: Number(room.bidEndsAt),
    }
    const tick = () => {
      if (!active) return
      const localNow = Date.now()
      const now = localNow + serverOffset
      setClockNow(localNow)
      const finalizeAt = target.bidEndsAt + (room.rtmPhase || isHost ? 0 : 1500)
      if (now >= finalizeAt) {
        finalizeCurrentItem(target).then((finished) => {
          if (active && !finished) timeout = window.setTimeout(tick, 1500)
        })
        return
      }
      timeout = window.setTimeout(tick, 250)
    }
    timeout = window.setTimeout(tick, 250)
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [finalizeCurrentItem, isHost, joined, room?.bidEndsAt, room?.itemIndex, room?.phase, room?.rtmPhase, serverOffset])

  useEffect(() => {
    if (!joined || !roomCode || room?.phase !== 'unsold' || !room.unsoldRoundStartsAt) return undefined
    let timeout
    let active = true
    const startsAt = Number(room.unsoldRoundStartsAt)
    const tick = async () => {
      if (!active) return
      const now = Date.now() + serverOffset
      if (now < startsAt) {
        timeout = window.setTimeout(tick, Math.min(startsAt - now, 250))
        return
      }
      try {
        const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
          if (!current) return
          const state = normalizeRoomState(current)
          if (
            state.phase !== 'unsold'
            || Number(state.unsoldRoundStartsAt) !== startsAt
            || state.bidEndsAt
          ) return
          const activationNow = Date.now() + serverOffset
          if (activationNow < startsAt) return
          state.unsoldRoundStartsAt = null
          state.bidEndsAt = activationNow + state.timerDuration * 1000
          return state
        })
        if (!result.committed && active) {
          const latest = result.snapshot.val()
          if (
            latest?.phase === 'unsold'
            && Number(latest.unsoldRoundStartsAt) === startsAt
            && !latest.bidEndsAt
          ) timeout = window.setTimeout(tick, 250)
        }
      } catch (reason) {
        reportError(reason)
        if (active) timeout = window.setTimeout(tick, 1000)
      }
    }
    tick()
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [joined, room?.phase, room?.unsoldRoundStartsAt, roomCode, serverOffset])

  useEffect(() => {
    if (!joined || !roomCode || room?.phase !== 'results-transition' || !room.resultsAvailableAt) return undefined
    let timeout
    let active = true
    const resultsAt = Number(room.resultsAvailableAt)
    const tick = async () => {
      if (!active) return
      const now = Date.now() + serverOffset
      if (now < resultsAt) {
        timeout = window.setTimeout(tick, Math.min(resultsAt - now, 250))
        return
      }
      try {
        const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
          if (!current) return
          const state = normalizeRoomState(current)
          if (state.phase !== 'results-transition' || Number(state.resultsAvailableAt) !== resultsAt) return
          const activationNow = Date.now() + serverOffset
          if (activationNow < resultsAt) return
          state.phase = 'results'
          state.status = 'complete'
          state.resultsAvailableAt = null
          return state
        })
        if (!result.committed && active) {
          const latest = result.snapshot.val()
          if (latest?.phase === 'results-transition' && Number(latest.resultsAvailableAt) === resultsAt) {
            timeout = window.setTimeout(tick, 250)
          }
        }
      } catch (reason) {
        reportError(reason)
        if (active) timeout = window.setTimeout(tick, 1000)
      }
    }
    tick()
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [joined, room?.phase, room?.resultsAvailableAt, roomCode, serverOffset])

  const joinOrCreate = useCallback(async (create) => {
    const cleanName = managerName.trim().slice(0, 24)
    const code = create ? Math.random().toString(36).slice(2, 8).toUpperCase() : roomCode.replace(/\s+/g, '').toUpperCase()
    if (!cleanName) return setError('Enter your manager name to continue.')
    if (!create && !/^[A-Z0-9]{4,8}$/.test(code)) return setError('Enter a valid room code (4–8 letters or numbers).')
    setBusy(true)
    setError('')
    try {
      const roomRef = ref(db, `${ROOM_ROOT}/${code}`)
      let preflightRoom = null
      if (!create) {
        const roomSnapshot = await get(roomRef)
        if (!roomSnapshot.exists()) throw new Error('Room not found. Check the code and try again.')
        preflightRoom = normalizeRoomState(roomSnapshot.val())
      }
      let transactionHasRoom = false
      let matchedManagerId = managerId
      const result = await runTransaction(roomRef, (current) => {
        if (create) return current ? undefined : makeRoom(managerId, cleanName)
        let roomState = current
        if (!roomState && !transactionHasRoom && preflightRoom) {
          transactionHasRoom = true
          roomState = JSON.parse(JSON.stringify(preflightRoom))
        } else if (roomState) {
          transactionHasRoom = true
        }
        if (!roomState) return
        normalizeRoomState(roomState)
        const normalizedName = cleanName.toLowerCase()
        const managerEntries = Object.entries(roomState.managers || {})
        const existingEntry = managerEntries.find(([id, entry]) => (
          id === managerId
          || entry.id === managerId
        )) || managerEntries.find(([, entry]) => entry.name?.trim().toLowerCase() === normalizedName)
        if (existingEntry) {
          matchedManagerId = existingEntry[0]
          return roomState
        }
        if (roomState.phase !== 'lobby') return
        if (Object.keys(roomState.managers || {}).length >= 10) return
        roomState.managers = roomState.managers || {}
        roomState.managers[managerId] = { id: managerId, name: cleanName, purse: roomState.settings.purse, teamId: null, teamCode: null, teamPrice: 0, rtmRemaining: 1, squad: [] }
        return roomState
      })
      if (!result.committed) {
        if (create) throw new Error('That room code was just taken. Please create the room again.')
        const snapshot = result.snapshot.val()
        if (!snapshot) throw new Error('This room is no longer available. Ask the host for a new invite link.')
        const hasMatchingManager = Object.entries(snapshot.managers || {}).some(([id, entry]) => (
          id === managerId
          || entry.id === managerId
          || entry.name?.trim().toLowerCase() === cleanName.toLowerCase()
        ))
        if (snapshot.phase !== 'lobby' && !hasMatchingManager) throw new Error('This auction has already started.')
        if (Object.keys(snapshot.managers || {}).length >= 10 && !hasMatchingManager) throw new Error('This room is full (10 managers maximum).')
        throw new Error('Could not join this room. Please retry.')
      }
      const joinedRoom = normalizeRoomState(result.snapshot.val())
      const joinedManager = joinedRoom.managers[matchedManagerId]
      if (!joinedManager) throw new Error('Could not recover your manager seat. Please retry.')
      setManagerId(matchedManagerId)
      setManagerName(joinedManager.name || cleanName)
      saveActiveSession(code, matchedManagerId, joinedManager.name || cleanName)
      setRoomCode(code)
      lastSeenAuctionEvent.current = null
      hasObservedAuctionSnapshot.current = false
      window.history.replaceState({}, '', `${window.location.pathname}?room=${code}`)
      setJoined(true)
      setNotice(create
        ? 'Room created. Share the invite link with your managers.'
        : joinedRoom.phase === 'lobby' ? 'You’re in. Waiting for the host to start.' : 'Rejoined your seat in the live auction.')
    } catch (reason) {
      reportError(reason)
    } finally {
      setBusy(false)
    }
  }, [managerId, managerName, roomCode])

  useEffect(() => {
    if (autoReconnectAttempted.current || !savedSession) return
    const requestedRoom = new URLSearchParams(window.location.search).get('room')?.replace(/\s+/g, '').toUpperCase()
    if (requestedRoom && requestedRoom !== savedSession.roomCode) return
    autoReconnectAttempted.current = true
    const reconnectTimeout = window.setTimeout(() => joinOrCreate(false), 0)
    return () => window.clearTimeout(reconnectTimeout)
  }, [joinOrCreate, savedSession])

  const updateSettings = async (key, value) => {
    if (!isHost || room?.phase !== 'lobby') return
    try {
      const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
        if (!current) return
        const state = normalizeRoomState(current)
        if (state.hostId !== managerId || state.phase !== 'lobby') return
        state.settings[key] = value
        if (key === 'timerDuration') state.timerDuration = value
        if (key === 'squadSize') state.squadSize = value
        Object.values(state.managers).forEach((entry) => { entry.purse = state.settings.purse })
        return state
      })
      if (!result.committed) throw new Error('Only the host can edit room settings before the auction starts.')
    } catch (reason) {
      reportError(reason)
    }
  }

  const startAuction = async () => {
    let preparedSquadSize = squadSize
    let preparedManagerCount = members.length
    let preparedPlayerPool = shufflePlayerPool(getPlayerPool(preparedManagerCount, preparedSquadSize))
    const preparedTeamPool = shuffleArray(IPL_TEAMS.map((team) => team.id))
    try {
      const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
        if (!current) return
        const state = normalizeRoomState(current)
        if (state.hostId !== managerId || state.phase !== 'lobby' || Object.keys(state.managers).length < 2) return
        const managerCount = Object.keys(state.managers).length
        if (managerCount !== preparedManagerCount || state.squadSize !== preparedSquadSize) {
          preparedManagerCount = managerCount
          preparedSquadSize = state.squadSize
          preparedPlayerPool = shufflePlayerPool(getPlayerPool(preparedManagerCount, preparedSquadSize))
        }
        state.status = 'live'
        state.phase = 'franchises'
        state.teamPool = [...preparedTeamPool]
        state.teamOrder = [...preparedTeamPool]
        state.playerPool = [...preparedPlayerPool]
        state.unsoldPlayers = []
        state.unsoldPool = []
        state.itemIndex = 0
        state.currentTeamId = state.teamPool[0]
        state.currentBid = 0.5
        state.currentBidder = null
        state.bidEndsAt = Date.now() + serverOffset + state.timerDuration * 1000
        return state
      })
      if (!result.committed) throw new Error('At least two managers must join before the host can start.')
    } catch (reason) {
      reportError(reason)
    }
  }

  const placeBid = async (increment) => {
    if (actionLock.current || isBlockOpening || room?.currentBidder === managerId) return
    actionLock.current = true
    setIsBidding(true)
    setError('')
    const targetPhase = room?.phase
    const targetItemIndex = room?.itemIndex
    const targetItemId = targetPhase === 'franchises' ? room?.currentTeamId : room?.currentPlayerId
    try {
      const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
        if (!current) return
        const state = normalizeRoomState(current)
        const bidder = state.managers[managerId]
        const now = Date.now() + serverOffset
        const currentItemId = state.phase === 'franchises' ? state.currentTeamId : state.currentPlayerId
        if (state.phase !== targetPhase || state.itemIndex !== targetItemIndex || currentItemId !== targetItemId) return
        if (!bidder || !state.bidEndsAt || state.bidEndsAt <= now || state.currentBidder === managerId || state.rtmPhase) return
        const nextBid = Number((Number(state.currentBid || 0) + increment).toFixed(2))
        if (state.phase === 'franchises') {
          if (bidder.teamId || nextBid > bidder.purse) return
        } else if (['players', 'unsold'].includes(state.phase)) {
          const player = PLAYER_BY_ID[state.currentPlayerId]
          if (!player || nextBid > maxPlayerBid(bidder, player, state.squadSize)) return
        } else return
        state.currentBid = nextBid
        state.currentBidder = managerId
        state.bidEndsAt = now + state.timerDuration * 1000
        return state
      })
      if (!result.committed) setNotice('Bid not placed — purse, squad rules, or another manager’s bid changed.')
    } catch (reason) {
      reportError(reason)
    } finally {
      actionLock.current = false
      setIsBidding(false)
    }
  }

  const resolveRtm = async (action, increment = 0) => {
    if (actionLock.current) return
    actionLock.current = true
    setIsBidding(true)
    setError('')
    try {
      const result = await runTransaction(ref(db, `${ROOM_ROOT}/${roomCode}`), (current) => {
        if (!current) return
        const state = normalizeRoomState(current)
        const now = Date.now() + serverOffset
        if (!applyRtmAction(state, managerId, action, increment, now)) return
        return state
      })
      if (!result.committed) setNotice('RTM action not accepted — the offer, timer, or squad eligibility changed.')
    } catch (reason) {
      reportError(reason)
    } finally {
      actionLock.current = false
      setIsBidding(false)
    }
  }

  const skipItem = async () => {
    if (!isHost) return
    if (!room || !['franchises', 'players', 'unsold'].includes(room.phase)) return
    const advanced = await finalizeCurrentItem({
      phase: room.phase,
      itemIndex: room.itemIndex,
      bidEndsAt: Number(room.bidEndsAt),
    }, true)
    if (!advanced) setError('The current item could not be advanced. Please retry.')
  }

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}?room=${roomCode}`)
      setCopyDone(true)
      window.setTimeout(() => setCopyDone(false), 1800)
    } catch {
      reportError(new Error('Clipboard access is unavailable. Copy the room code instead: ' + roomCode))
    }
  }

  const roleColor = (role) => ({
    BAT: 'bg-amber-400/15 text-amber-300 ring-amber-300/20',
    BOWL: 'bg-sky-400/15 text-sky-300 ring-sky-300/20',
    WK: 'bg-fuchsia-400/15 text-fuchsia-300 ring-fuchsia-300/20',
    AR: 'bg-emerald-400/15 text-emerald-300 ring-emerald-300/20',
  }[role] || 'bg-zinc-700 text-zinc-300')

  const changeRoom = () => {
    clearActiveSession()
    setJoined(false)
    setRoom(null)
    setNotice('')
    setAuctionStamp(null)
    lastSeenAuctionEvent.current = null
    hasObservedAuctionSnapshot.current = false
    window.history.replaceState({}, '', window.location.pathname)
  }

  if (!joined || !room) {
    return (
      <main className="relative min-h-screen overflow-hidden bg-[#080b10] text-zinc-100">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(242,184,75,0.12),transparent_48%)]" />
        <header className="relative mx-auto flex max-w-7xl items-center justify-between px-5 py-6 sm:px-8">
          <div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-amber-300 text-zinc-950"><Gavel size={21} /></span><span className="font-black tracking-tight">MEGA<span className="text-amber-300">AUCTION</span></span></div>
          <span className="hidden items-center gap-2 text-xs font-semibold uppercase tracking-[.2em] text-zinc-500 sm:flex"><span className="size-2 animate-pulse rounded-full bg-emerald-400" /> Friends-only live room</span>
        </header>
        <section className="relative mx-auto grid min-h-[calc(100vh-88px)] max-w-7xl items-center gap-12 px-5 pb-14 pt-6 sm:px-8 lg:grid-cols-[1.05fr_.95fr]">
          <div className="max-w-2xl">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-amber-300/20 bg-amber-300/5 px-4 py-2 text-xs font-bold uppercase tracking-[.18em] text-amber-200"><Sparkles size={14} /> 2008 — 2026 edition</div>
            <h1 className="max-w-xl text-5xl font-black leading-[.98] tracking-[-.055em] sm:text-7xl">Build your<br /><span className="text-amber-300">dream XI.</span></h1>
            <p className="mt-6 max-w-lg text-base leading-7 text-zinc-400 sm:text-lg">Pick a franchise, outbid your friends for the legends, and take your squad to the top of the leaderboard.</p>
            <div className="mt-10 grid max-w-lg grid-cols-3 gap-3">
              {[[String(IPL_TEAMS.length), 'franchises'], [String(IPL_PLAYERS.length), 'players'], ['2–10', 'managers']].map(([value, label]) => <div key={label} className="rounded-2xl border border-white/[.07] bg-white/[.025] p-4"><div className="text-2xl font-black text-zinc-100">{value}</div><div className="mt-1 text-[10px] font-bold uppercase tracking-[.18em] text-zinc-500">{label}</div></div>)}
            </div>
          </div>
          <div className="mx-auto w-full max-w-md rounded-3xl border border-white/10 bg-[#11161e]/90 p-6 shadow-2xl shadow-black/30 sm:p-8">
            <div className="mb-7"><p className="text-xs font-bold uppercase tracking-[.18em] text-amber-300">Enter the auction</p><h2 className="mt-2 text-2xl font-extrabold tracking-tight">Manager’s dugout</h2><p className="mt-2 text-sm text-zinc-500">Create a room or jump into your friends’ lobby.</p></div>
            <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400" htmlFor="manager-name">Manager name</label>
            <input id="manager-name" autoComplete="nickname" maxLength={24} value={managerName} onChange={(event) => setManagerName(event.target.value)} placeholder="e.g. The Cover Drive" className="mb-5 w-full rounded-xl border border-white/10 bg-black/25 px-4 py-3.5 text-sm outline-none transition focus:border-amber-300/60 focus:ring-2 focus:ring-amber-300/10" />
            <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400" htmlFor="room-code">Room code</label>
            <input id="room-code" maxLength={24} value={roomCode} onChange={(event) => setRoomCode(event.target.value.replace(/\s+/g, '').toUpperCase())} placeholder="Enter your invite code" className="w-full rounded-xl border border-white/10 bg-black/25 px-4 py-3.5 text-sm uppercase tracking-[.18em] outline-none transition placeholder:normal-case placeholder:tracking-normal focus:border-amber-300/60 focus:ring-2 focus:ring-amber-300/10" />
            <button disabled={busy} onClick={() => joinOrCreate(false)} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-300 px-4 py-3.5 text-sm font-black text-zinc-950 transition hover:bg-amber-200 disabled:opacity-50">{busy ? 'Connecting…' : 'Join room'} <ArrowUpRight size={17} /></button>
            <div className="my-4 flex items-center gap-3 text-[10px] font-bold uppercase tracking-[.18em] text-zinc-600"><span className="h-px flex-1 bg-white/10" /> or <span className="h-px flex-1 bg-white/10" /></div>
            <button disabled={busy} onClick={() => joinOrCreate(true)} className="w-full rounded-xl border border-white/10 px-4 py-3.5 text-sm font-bold text-zinc-200 transition hover:border-white/25 hover:bg-white/[.04] disabled:opacity-50">Create a new room</button>
            {error && <p role="alert" className="mt-4 rounded-lg border border-rose-400/20 bg-rose-400/5 px-3 py-2 text-sm text-rose-300">{error}</p>}
            <p className="mt-5 text-center text-[11px] leading-5 text-zinc-600">Invite-only private rooms · No account required</p>
          </div>
        </section>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-[#080b10] text-zinc-100">
      {!isLiveAuction && <header className="sticky top-0 z-30 border-b border-white/[.07] bg-[#080b10]/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3"><span className="grid size-9 place-items-center rounded-xl bg-amber-300 text-zinc-950"><Gavel size={18} /></span><div><div className="text-sm font-black leading-tight">MEGA<span className="text-amber-300">AUCTION</span></div><div className="text-[9px] font-bold uppercase tracking-[.18em] text-zinc-600">IPL 2008–2026</div></div></div>
          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-xl border border-white/[.08] bg-white/[.03] px-3 py-2 sm:flex"><span className={`size-2 rounded-full ${room.phase === 'lobby' ? 'bg-zinc-500' : 'animate-pulse bg-emerald-400'}`} /><span className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">{room.phase === 'lobby' ? 'Lobby' : room.phase === 'results' ? 'Results' : room.phase === 'results-transition' ? 'Finalizing' : 'Live auction'}</span><span className="text-xs font-black tracking-[.15em] text-zinc-100">{roomCode}</span></div>
            <button onClick={copyInvite} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2.5 text-xs font-bold transition hover:bg-white/[.06]">{copyDone ? <Check size={15} className="text-emerald-300" /> : <Clipboard size={15} />}<span className="hidden sm:inline">{copyDone ? 'Copied!' : 'Copy invite link'}</span><span className="sm:hidden">{copyDone ? 'Copied' : 'Invite'}</span></button>
            <button onClick={changeRoom} title="Leave room" className="grid size-10 place-items-center rounded-xl border border-white/10 text-zinc-500 transition hover:border-rose-300/20 hover:text-rose-300"><X size={17} /></button>
          </div>
        </div>
        {['players', 'unsold'].includes(room.phase) && <div className="mx-auto max-w-[1440px] px-4 pb-3 sm:px-6">
          <div className={`rounded-xl border px-3 py-2.5 ${isUnsoldRound ? 'border-amber-300/40 bg-gradient-to-r from-rose-950/60 via-amber-950/50 to-rose-950/60' : 'border-sky-300/20 bg-sky-300/[.06]'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`text-[10px] font-black uppercase tracking-wider sm:text-xs ${isUnsoldRound ? 'animate-pulse text-amber-200' : 'text-sky-200'}`}>
                {isUnsoldRound
                  ? `FINAL ROUND: UNSOLD PLAYERS • Player ${room.itemIndex + 1} of ${roundPool.length} (${playersRemaining} left)`
                  : `ROUND 1: MAIN AUCTION • Player ${room.itemIndex + 1} of ${roundPool.length} (${playersRemaining} left)`}
              </span>
              {isUnsoldRound && <span className="rounded-lg border border-amber-200/20 bg-black/25 px-2.5 py-1 text-[9px] font-black uppercase tracking-wider text-amber-100 sm:text-[10px]">Total Open Slots Left in Room: {totalOpenSlots}</span>}
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-black/35">
              <div className={`h-full rounded-full transition-[width] duration-300 ${isUnsoldRound ? 'bg-gradient-to-r from-rose-400 to-amber-300' : 'bg-sky-300'}`} style={{ width: `${roundProgress}%` }} />
            </div>
          </div>
        </div>}
      </header>}

      <div className={isLiveAuction ? 'mx-auto w-full max-w-[1600px] px-2 py-2 sm:px-4 lg:px-6' : 'mx-auto max-w-[1440px] px-4 pb-16 pt-6 sm:px-6 sm:pt-8'}>
        {error && <div role="alert" className="mb-5 flex items-center justify-between rounded-xl border border-rose-400/20 bg-rose-400/5 px-4 py-3 text-sm text-rose-300">{error}<button onClick={() => setError('')} aria-label="Dismiss error"><X size={16} /></button></div>}
        {notice && <div className="mb-5 flex items-center justify-between rounded-xl border border-amber-300/15 bg-amber-300/[.05] px-4 py-3 text-sm text-amber-100">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss message"><X size={16} /></button></div>}

        {room.phase === 'lobby' && <section className="mx-auto max-w-5xl">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4"><div><div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[.2em] text-amber-300"><Users size={15} /> Pre-auction lobby</div><h1 className="text-3xl font-black tracking-tight sm:text-4xl">The room is ready.</h1><p className="mt-2 text-sm text-zinc-500">Share the invite and get your managers in the dugout.</p></div><button onClick={copyInvite} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm font-bold hover:bg-white/[.06]"><Clipboard size={16} /> {copyDone ? 'Link copied' : 'Copy invite link'}</button></div>
          <div className="grid gap-5 lg:grid-cols-[1.1fr_.9fr]">
            <div className="rounded-2xl border border-white/[.08] bg-[#10151d] p-5 sm:p-6">
              <div className="mb-5 flex items-center justify-between"><div><h2 className="font-extrabold">Managers <span className="ml-1 text-zinc-500">{members.length}/10</span></h2><p className="mt-1 text-xs text-zinc-600">At least 2 managers required</p></div><span className="rounded-lg bg-white/[.04] px-3 py-2 text-xs font-black tracking-[.18em]">{roomCode}</span></div>
              <div className="space-y-2">{members.map((entry, index) => <div key={entry.id} className="flex items-center gap-3 rounded-xl border border-white/[.05] bg-white/[.02] px-3 py-3"><span className="grid size-9 place-items-center rounded-lg bg-zinc-800 text-xs font-black text-zinc-300">{entry.name.slice(0, 2).toUpperCase()}</span><div className="min-w-0 flex-1"><div className="truncate text-sm font-bold">{entry.name}{entry.id === managerId && <span className="ml-2 text-[10px] font-semibold text-zinc-600">YOU</span>}</div><div className="mt-0.5 text-[10px] text-zinc-600">{entry.id === room.hostId ? 'Room host' : `Manager ${index + 1}`}</div></div>{entry.id === room.hostId && <Crown size={16} className="text-amber-300" />}</div>)}
                {members.length < 2 && <div className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-sm text-zinc-600">Waiting for another manager to join…</div>}</div>
            </div>
            <div className="rounded-2xl border border-white/[.08] bg-[#10151d] p-5 sm:p-6">
              <div className="mb-5 flex items-start justify-between"><div><h2 className="font-extrabold">Auction settings</h2><p className="mt-1 text-xs text-zinc-600">{isHost ? 'Only you can change these before start.' : 'The host controls room settings.'}</p></div>{isHost && <Crown size={17} className="text-amber-300" />}</div>
              <div className="space-y-4">
                <Setting label="Starting purse" value={room.settings.purse} suffix="Cr" options={Array.from({ length: 26 }, (_, index) => 50 + index * 10)} disabled={!isHost} onChange={(value) => updateSettings('purse', value)} />
                <Setting label="Players per team" value={room.settings.squadSize} options={[4, 5, 7, 11, 15, 18]} disabled={!isHost} onChange={(value) => updateSettings('squadSize', value)} />
                <Setting label="Bid timer" value={room.settings.timerDuration} suffix="sec" options={[10, 15, 20, 30]} disabled={!isHost} onChange={(value) => updateSettings('timerDuration', value)} />
              </div>
              {isHost ? <button onClick={startAuction} disabled={members.length < 2} className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-300 px-4 py-3.5 text-sm font-black text-zinc-950 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-35"><Gavel size={17} /> Start auction</button> : <div className="mt-7 rounded-xl bg-white/[.03] px-4 py-3 text-center text-xs text-zinc-500">Waiting for <span className="font-bold text-zinc-300">{room.managers[room.hostId]?.name || 'host'}</span> to start…</div>}
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">{[['Phase 1', 'Win a franchise'], ['Phase 2', 'Build your squad'], ['Phase 3', 'Claim the trophy']].map(([title, detail], i) => <div key={title} className="flex flex-1 items-center gap-3 rounded-xl border border-white/[.06] px-4 py-3"><span className="grid size-8 place-items-center rounded-lg bg-amber-300/10 text-xs font-black text-amber-300">0{i + 1}</span><div><div className="text-xs font-bold">{title}</div><div className="text-[10px] text-zinc-600">{detail}</div></div></div>)}</div>
        </section>}

        {isLiveAuction && <LiveAuctionHUD
          room={room}
          manager={manager}
          managerId={managerId}
          members={members}
          activeTeam={activeTeam}
          activePlayer={activePlayer}
          currentBidderName={currentBidderName}
          squadSize={squadSize}
          myTeam={myTeam}
          mySquad={mySquad}
          auctionPool={auctionPool}
          secondsLeft={secondsLeft}
          isUnsoldRound={isUnsoldRound}
          isBlockOpening={isBlockOpening}
          isBidding={isBidding}
          bidDisabled={bidDisabled}
          playerLockReason={playerLockReason}
          isHost={isHost}
          roleColor={roleColor}
          placeBid={placeBid}
          resolveRtm={resolveRtm}
          skipItem={skipItem}
          copyInvite={copyInvite}
          copyDone={copyDone}
          changeRoom={changeRoom}
        />}

        {room.phase === 'results' && season && <ResultsDashboard season={season} onBack={changeRoom} />}
      </div>
      {showUnsoldTransition && <div role="alert" aria-live="assertive" className="round-transition-backdrop fixed inset-0 z-[120] grid place-items-center bg-black/80 px-4 backdrop-blur-md">
        <div className="unsold-round-banner w-full max-w-2xl rounded-3xl border border-amber-300/50 bg-gradient-to-br from-rose-950 via-[#24150d] to-amber-950 p-7 text-center shadow-2xl shadow-amber-950/60 sm:p-10">
          <div className="mx-auto mb-5 grid size-16 place-items-center rounded-2xl border border-amber-200/30 bg-amber-300/10 text-amber-200"><Gavel size={30} /></div>
          <p className="text-[10px] font-black uppercase tracking-[.28em] text-amber-300">The main player pool has ended</p>
          <h2 className="mt-3 text-2xl font-black uppercase leading-tight tracking-tight text-white sm:text-4xl">FINAL ROUND: UNSOLD ACCELERATED ROUND</h2>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-6 text-amber-100/80 sm:text-base">Last chance to fill remaining squad slots! Final Leaderboard &amp; Awards will be declared right after this round.</p>
          <div className="mx-auto mt-6 h-1.5 max-w-sm overflow-hidden rounded-full bg-black/40"><div className="round-countdown-bar h-full w-full origin-left rounded-full bg-amber-300" /></div>
        </div>
      </div>}
      {showResultsTransition && <div role="alert" aria-live="assertive" className="round-transition-backdrop fixed inset-0 z-[120] grid place-items-center bg-black/80 px-4 backdrop-blur-md">
        <div className="results-transition-banner w-full max-w-xl rounded-3xl border border-emerald-300/40 bg-gradient-to-br from-emerald-950 via-[#101b19] to-sky-950 p-7 text-center shadow-2xl shadow-emerald-950/50 sm:p-9">
          <div className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl border border-emerald-200/25 bg-emerald-300/10 text-emerald-200"><Trophy size={27} /></div>
          <h2 className="text-2xl font-black uppercase leading-tight tracking-tight text-white sm:text-3xl">AUCTION COMPLETE — Calculating Final Rankings...</h2>
          <p className="mt-3 text-sm text-emerald-100/75">Preparing the Final Team Score leaderboard and season awards.</p>
        </div>
      </div>}
      {auctionStamp && <div key={auctionStamp.id} className="pointer-events-none fixed inset-0 z-[100] grid place-items-center bg-black/35 px-4">
        <div className={`auction-stamp w-full max-w-sm rounded-3xl border p-7 text-center shadow-2xl ${auctionStamp.sold ? 'border-emerald-300/40 bg-emerald-950/95 shadow-emerald-950/40' : 'border-rose-300/40 bg-rose-950/95 shadow-rose-950/40'}`}>
          <div className={`mx-auto mb-3 grid size-16 place-items-center rounded-2xl ${auctionStamp.sold ? 'bg-emerald-300 text-emerald-950' : 'bg-rose-300 text-rose-950'}`}><Gavel size={34} /></div>
          <div className={`text-4xl font-black italic tracking-wider ${auctionStamp.sold ? 'text-emerald-200' : 'text-rose-200'}`}>{auctionStamp.sold ? 'SOLD!' : 'UNSOLD'}</div>
          <div className="mt-2 text-sm font-bold text-white">{auctionStamp.itemName}</div>
          <div className="mt-2 text-xs text-white/65">{auctionStamp.sold ? `To ${auctionStamp.buyerName} · ${money(auctionStamp.price)}` : 'No bids received'}</div>
        </div>
      </div>}
    </main>
  )
}

function Setting({ label, value, options, suffix = '', disabled, onChange }) {
  return <label className="flex items-center justify-between gap-4 rounded-xl border border-white/[.06] bg-black/15 px-3.5 py-3"><span className="text-xs font-semibold text-zinc-400">{label}</span><select value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} className="rounded-lg border border-white/[.08] bg-[#171d27] px-3 py-2 text-xs font-black text-zinc-100 outline-none focus:border-amber-300/50 disabled:opacity-50">{options.map((option) => <option key={option} value={option}>{option} {suffix}</option>)}</select></label>
}

function LiveAuctionHUD({
  room, manager, managerId, members, activeTeam, activePlayer, currentBidderName, squadSize,
  myTeam, mySquad, auctionPool, secondsLeft, isUnsoldRound,
  isBlockOpening, isBidding, bidDisabled, playerLockReason, isHost,
  roleColor, placeBid, resolveRtm, skipItem, copyInvite, copyDone, changeRoom,
}) {
  const leadingManager = room.managers[room.currentBidder]
  const leadingTeam = room.phase === 'franchises'
    ? activeTeam
    : franchiseById(leadingManager?.teamId)
  const isPlayersPhase = ['players', 'unsold'].includes(room.phase)
  const timerUrgent = secondsLeft < 4
  const statItems = activePlayer
    ? activePlayer.role === 'BOWL'
      ? [['MAT', activePlayer.matches], ['WKTS', activePlayer.wickets], ['ECON', activePlayer.economy], ['AVG', activePlayer.bowlingAvg]]
      : activePlayer.role === 'AR'
        ? [['MAT', activePlayer.matches], ['RUNS', activePlayer.runs?.toLocaleString()], ['WKTS', activePlayer.wickets], ['ECON', activePlayer.economy]]
        : [['MAT', activePlayer.matches], ['RUNS', activePlayer.runs?.toLocaleString()], ['AVG', activePlayer.battingAvg], ['SR', activePlayer.strikeRate]]
    : []
  const shownStats = statItems.map(([label, value]) => [label, activePlayer.statsVerified ? value : '—'])
  const bidReason = playerLockReason
    || (isBlockOpening ? 'Bidding opens shortly' : '')
    || (isBidding ? 'Placing your bid…' : '')
    || (room.currentBidder === managerId ? 'You are leading this bid' : '')
    || (secondsLeft <= 0 ? 'Bidding has closed' : '')
    || (room.phase === 'franchises' && manager?.teamId ? 'Your franchise is secured' : '')
    || (!manager?.teamId && isPlayersPhase ? 'Win a franchise before bidding' : '')
    || (bidDisabled ? 'Bid unavailable under current purse or squad rules' : '')
  const nextBid = Number((Number(room.currentBid || 0) + 0.5).toFixed(2))
  const phaseLabel = room.phase === 'franchises'
    ? 'FRANCHISE'
    : isUnsoldRound ? 'UNSOLD' : 'MAIN'
  const roundCounter = `${room.itemIndex + 1}/${auctionPool.length}`
  const rtmOwnerName = room.managers[room.rtmOwnerId]?.name
  const originalBidder = room.managers[room.rtmOriginalBidder]
  const canRtmMatch = manager?.rtmRemaining === 1
    && Number(manager.purse || 0) >= Number(room.currentBid || 0)
    && mySquad.length < squadSize
    && (!activePlayer?.isOverseas || mySquad.filter(({ player }) => player.isOverseas).length < 4)

  return <>
    <section className="flex flex-col gap-2">
      <div className="grid gap-1.5 lg:grid-cols-12 lg:gap-3">
      <header className="col-span-full flex h-12 min-w-0 items-center gap-1.5 rounded-xl border border-white/[.07] bg-[#10151d] px-2 sm:gap-2 sm:px-3">
        <span className={`shrink-0 rounded-lg px-2 py-1 text-[9px] font-black tracking-wide sm:text-[10px] ${isUnsoldRound ? 'animate-pulse bg-rose-500/15 text-rose-200 ring-1 ring-rose-400/30' : 'bg-white/[.06] text-zinc-200'}`}>
          {room.rtmPhase ? `RTM ${room.rtmPhase}` : `${phaseLabel} ${roundCounter}`}
        </span>
        <span className="min-w-0 truncate rounded-lg bg-white/[.04] px-2 py-1 text-[9px] font-black text-zinc-400 sm:text-[10px]">
          {myTeam ? <span className="rounded px-1 py-0.5" style={{ backgroundColor: myTeam.color, color: myTeam.accent }}>{myTeam.short}</span> : 'NO TEAM'}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-[10px] font-black tabular-nums text-amber-200 sm:text-xs">
          ₹{Number(manager?.purse || 0).toFixed(1)} Cr
        </span>
        <span className="shrink-0 rounded-lg bg-white/[.04] px-2 py-1 text-[9px] font-bold text-zinc-300 sm:text-[10px]">
          {mySquad.length}/{squadSize}
        </span>
      </header>

      <section className="flex flex-col justify-center rounded-2xl border border-white/[.08] bg-[#10151d] px-3 py-2.5 sm:px-5 lg:col-span-12 lg:px-7 lg:py-4">
        <div className="flex flex-col justify-center">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="mb-1 text-[9px] font-black uppercase tracking-[.18em] text-amber-300">
                {room.phase === 'franchises' ? 'Franchise on the block' : isUnsoldRound ? 'Unsold player · final chance' : 'Live player auction'}
              </div>
              <h1 className="truncate text-xl font-black tracking-tight sm:text-2xl lg:text-3xl">
                {activePlayer ? playerLabel(activePlayer) : activeTeam?.name || 'Auction item'}
              </h1>
            </div>
            {activePlayer
              ? <div className="flex shrink-0 items-center gap-1.5">
                <span className={`rounded-md px-2 py-1 text-[9px] font-black ring-1 ${roleColor(activePlayer.role)}`}>{activePlayer.role}</span>
                {activePlayer.isOverseas && <span className="rounded-md bg-sky-400/10 px-1.5 py-1 text-[9px] font-black text-sky-200">OS</span>}
              </div>
              : activeTeam && <span className="grid size-10 shrink-0 place-items-center rounded-xl text-sm font-black sm:size-12" style={{ backgroundColor: activeTeam.color, color: activeTeam.accent }}>{activeTeam.short}</span>}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-2 text-[10px] text-zinc-400">
            {activePlayer
              ? <><span className="shrink-0">Base: {money(activePlayer.basePrice)}</span><span className="text-zinc-700">·</span><span className="truncate"><b className="text-amber-200">Peak:</b> {activePlayer.peakSeason || 'Not verified'}</span></>
              : <span className="truncate">{activeTeam ? `Active franchise · Base: ${money(0.5)}` : ''}</span>}
          </div>

          {activePlayer && <div className="mt-3 grid grid-cols-4 gap-1.5">
            {shownStats.map(([label, value]) => <div key={label} className="min-w-0 rounded-lg bg-black/25 px-1.5 py-2 text-center">
              <div className="text-[8px] font-bold tracking-wider text-zinc-600">{label}</div>
              <div className="mt-0.5 truncate text-xs font-black tabular-nums text-zinc-100 sm:text-sm">{value ?? '—'}</div>
            </div>)}
          </div>}

          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-white/[.06] bg-black/20 px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[8px] font-black uppercase tracking-[.18em] text-zinc-600">Current bid</div>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-2xl font-black tabular-nums text-amber-300 sm:text-3xl">{money(room.currentBid)}</span>
                {leadingTeam && <span className="shrink-0 rounded px-1.5 py-0.5 text-[9px] font-black" style={{ backgroundColor: leadingTeam.color, color: leadingTeam.accent }}>{leadingTeam.short}</span>}
                <span className="truncate text-[10px] font-semibold text-zinc-400">{currentBidderName || 'No bids yet'}</span>
              </div>
            </div>
            <div className={`flex min-w-[70px] flex-col items-center rounded-lg border px-2 py-1 ${timerUrgent ? 'animate-pulse border-rose-400/40 bg-rose-400/10 text-rose-200' : 'border-white/[.07] bg-white/[.03] text-zinc-100'}`}>
              <span className="text-[7px] font-bold uppercase tracking-widest text-zinc-500">Time</span>
              <span className="text-xl font-black tabular-nums">{secondsLeft}s</span>
            </div>
          </div>
        </div>

        <div className="mt-2 shrink-0 border-t border-white/[.06] pt-2.5 pb-1">
          {playerLockReason && <div role="status" className="mb-2 truncate rounded-lg border border-rose-300/20 bg-rose-300/[.06] px-2.5 py-1.5 text-[9px] font-bold text-rose-200">{playerLockReason}</div>}
          {room.rtmPhase === 'OFFER' && (managerId === room.rtmOwnerId
            ? <button type="button" disabled={isBidding || secondsLeft <= 0} onClick={() => resolveRtm('claim')} className="min-h-12 w-full rounded-xl bg-amber-300 px-3 text-sm font-black text-zinc-950 disabled:opacity-40">Use RTM (₹{Number(room.currentBid).toFixed(2)} Cr)</button>
            : <div className="rounded-xl border border-white/[.07] px-3 py-3 text-center text-xs font-semibold text-zinc-400">RTM offer · Waiting for {rtmOwnerName || 'franchise owner'}</div>)}
          {room.rtmPhase === 'COUNTER' && (managerId === room.rtmOriginalBidder
            ? <div className="grid grid-cols-4 gap-1.5">
              <button type="button" disabled={isBidding || secondsLeft <= 0} onClick={() => resolveRtm('counter', 0)} className="min-h-12 rounded-xl bg-amber-300 px-1 text-[10px] font-black text-zinc-950 disabled:opacity-40 sm:text-xs">Hold ₹{Number(room.currentBid).toFixed(2)} Cr</button>
              {LIVE_QUICK_BIDS.map((amount) => {
                const raisedBid = Number((Number(room.currentBid) + amount).toFixed(2))
                const canRaise = originalBidder && raisedBid <= Number(originalBidder.purse || 0)
                return <button type="button" key={amount} disabled={isBidding || secondsLeft <= 0 || !canRaise} onClick={() => resolveRtm('counter', amount)} className="min-h-12 rounded-xl border border-white/[.09] bg-white/[.025] px-1 text-[10px] font-black text-zinc-300 transition hover:border-amber-300/30 hover:text-amber-200 disabled:opacity-35 sm:text-xs">+₹{amount} Cr</button>
              })}
            </div>
            : <div className="rounded-xl border border-white/[.07] px-3 py-3 text-center text-xs font-semibold text-zinc-400">RTM claimed · Waiting for {originalBidder?.name || 'highest bidder'}</div>)}
          {room.rtmPhase === 'MATCH' && (managerId === room.rtmOwnerId
            ? <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={isBidding || secondsLeft <= 0 || !canRtmMatch} onClick={() => resolveRtm('match')} className="min-h-12 rounded-xl bg-amber-300 px-2 text-xs font-black text-zinc-950 disabled:opacity-40">Match ₹{Number(room.currentBid).toFixed(2)} Cr</button>
              <button type="button" disabled={isBidding || secondsLeft <= 0} onClick={() => resolveRtm('pass')} className="min-h-12 rounded-xl border border-white/[.09] bg-white/[.025] px-2 text-xs font-black text-zinc-300 disabled:opacity-40">Pass</button>
            </div>
            : <div className="rounded-xl border border-white/[.07] px-3 py-3 text-center text-xs font-semibold text-zinc-400">Counter received · Waiting for {rtmOwnerName || 'franchise owner'}</div>)}
          {!room.rtmPhase && <div className="grid grid-cols-4 gap-1.5">
            <button type="button" disabled={bidDisabled} onClick={() => placeBid(0.5)} className="col-span-2 flex min-h-12 items-center justify-center gap-1 rounded-xl bg-amber-300 px-2 text-xs font-black text-zinc-950 transition hover:bg-amber-200 disabled:bg-zinc-800 disabled:text-zinc-500 sm:text-sm">
              {isBlockOpening ? 'Bidding opens…' : isBidding ? 'Placing…' : room.currentBidder === managerId ? 'You’re leading' : `BID ₹${nextBid.toFixed(1)} Cr`}
              {!isBlockOpening && !isBidding && room.currentBidder !== managerId && <ArrowUpRight size={15} />}
            </button>
            {LIVE_QUICK_BIDS.map((amount) => <button type="button" key={amount} disabled={bidDisabled} onClick={() => placeBid(amount)} className="min-h-12 rounded-xl border border-white/[.09] bg-white/[.025] px-1 text-[10px] font-black text-zinc-300 transition hover:border-amber-300/30 hover:text-amber-200 disabled:opacity-35 sm:text-xs">+{amount} Cr</button>)}
          </div>}
          {!room.rtmPhase && bidDisabled && !playerLockReason && <div role="status" className="mt-1 truncate text-center text-[9px] font-semibold text-zinc-500">{bidReason}</div>}
          {isHost && <button type="button" onClick={skipItem} className="mt-1 w-full text-center text-[9px] font-semibold text-zinc-600 hover:text-zinc-300">Skip / Next item</button>}
        </div>
      </section>

      </div>
    </section>

    {room.phase === 'franchises' && <section className="mt-4 rounded-2xl border border-white/[.08] bg-[#10151d] p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-extrabold">Active IPL Franchises</h2>
        <span className="text-[9px] font-bold uppercase tracking-wider text-zinc-500">{IPL_TEAMS.length} available</span>
      </div>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5 xl:grid-cols-10">
        {IPL_TEAMS.map((team) => {
          const owner = room.managers[room.teams?.[team.id]?.ownerId]
          const isCurrent = room.currentTeamId === team.id
          return <div key={team.id} className={`min-w-0 rounded-lg border px-2 py-2 ${isCurrent ? 'border-amber-300/50 bg-amber-300/[.07]' : 'border-white/[.06] bg-black/15'}`}>
            <div className="truncate text-[10px] font-black" style={{ color: team.color }}>{team.short}</div>
            <div className="mt-0.5 truncate text-[8px] text-zinc-500">{owner?.name || (isCurrent ? 'On the block' : 'Available')}</div>
          </div>
        })}
      </div>
    </section>}

    <section className="mt-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-extrabold sm:text-lg">Live Squads &amp; Purses</h2>
          <p className="mt-0.5 text-[10px] text-zinc-500 sm:text-xs">Managers · {members.length} · updates live through the auction</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={copyInvite} className="grid size-9 place-items-center rounded-lg border border-white/10 text-zinc-400 hover:bg-white/[.06]" aria-label={copyDone ? 'Invite link copied' : 'Copy invite link'}>{copyDone ? <Check size={14} className="text-emerald-300" /> : <Clipboard size={14} />}</button>
          <button type="button" onClick={changeRoom} className="grid size-9 place-items-center rounded-lg border border-white/10 text-zinc-500 hover:text-rose-300" aria-label="Leave room"><X size={14} /></button>
        </div>
      </div>
      <TeamsOverview
        members={members}
        managerId={managerId}
        squadSize={squadSize}
        roleColor={roleColor}
        startingPurse={room.settings?.purse ?? DEFAULT_SETTINGS.purse}
      />
    </section>
  </>
}

function TeamsOverview({ members, managerId, squadSize, roleColor, startingPurse }) {
  return <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-4 lg:grid lg:grid-cols-3 lg:overflow-visible xl:grid-cols-4">
    {members.map((entry) => {
      const team = franchiseById(entry.teamId)
      const squad = managerSquad(entry)
      const missing = missingMandatoryRoles(entry)
      const purse = Number(entry.purse || 0)
      const spent = Math.max(0, Number(startingPurse || 0) - purse)
      return <article key={entry.id} className="min-w-[235px] snap-start rounded-2xl border border-white/[.08] bg-[#10151d] p-3 sm:min-w-[260px] lg:min-w-0 lg:snap-none">
        <div className="flex items-start gap-2.5">
          {team
            ? <span className="grid size-10 shrink-0 place-items-center rounded-lg text-[10px] font-black" style={{ backgroundColor: team.color, color: team.accent }}>{team.short}</span>
            : <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-zinc-800 text-[10px] font-black text-zinc-400">TBD</span>}
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-xs font-bold">{entry.name}{entry.id === managerId && <span className="ml-1 text-[9px] font-semibold text-amber-300">(you)</span>}</h3>
            <p className="mt-0.5 truncate text-[10px] text-zinc-500">{team?.name || 'Franchise not selected'} · {team?.short || 'TBD'}</p>
          </div>
          <div className="shrink-0 text-right">
            <div className="text-[11px] font-black tabular-nums text-amber-100">₹{purse.toFixed(1)} Cr left</div>
            <div className="mt-0.5 text-[9px] tabular-nums text-zinc-500">Spent ₹{spent.toFixed(1)} Cr</div>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[.06] pt-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-zinc-300">Squad {squad.length}/{squadSize}</span>
            <span className="rounded-md border border-amber-300/20 bg-amber-300/[.06] px-1.5 py-0.5 text-[9px] font-black text-amber-200">RTM: {entry.rtmRemaining ?? 1}</span>
          </div>
          <div className="flex min-w-0 flex-wrap justify-end gap-1">
            {missing.length
              ? <><span className="text-[9px] font-bold text-rose-300">Needs:</span>{missing.map((role) => <span key={role} className={`rounded px-1.5 py-0.5 text-[8px] font-black ${roleColor(role)}`}>{role}</span>)}</>
              : <span className="text-[9px] font-semibold text-emerald-300">Roles covered</span>}
          </div>
        </div>
        <div className="mt-2.5 space-y-0.5 border-t border-white/[.06] pt-2">
          {squad.length ? squad.map(({ player, price }) => <div key={player.id} className="flex items-center justify-between gap-2 rounded-lg px-1 py-1.5 text-[10px]">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={`rounded px-1 py-0.5 text-[8px] font-black ${roleColor(player.role)}`}>{player.role}</span>
              {player.isOverseas && <span className="rounded bg-sky-400/10 px-1 py-0.5 text-[8px] font-black text-sky-300">OS</span>}
              <span className="truncate">{player.name}</span>
            </span>
            <span className="shrink-0 font-bold tabular-nums text-zinc-300">₹{Number(price || 0).toFixed(2)} Cr</span>
          </div>) : <div className="py-3 text-center text-[10px] text-zinc-600">No players bought yet</div>}
        </div>
      </article>
    })}
  </div>
}

function ResultsDashboard({ season, onBack }) {
  return <AuctionResultsView season={season} onBack={onBack} />
}

function AuctionResultsView({ season, onBack }) {
  const [activeTab, setActiveTab] = useState('standings')
  const champion = season.standings[0]
  const tabs = [
    ['standings', 'Standings & Awards'],
    ['squads', 'All Squads'],
  ]
  const roleColor = (role) => ({
    BAT: 'bg-amber-400/15 text-amber-300',
    BOWL: 'bg-sky-400/15 text-sky-300',
    WK: 'bg-fuchsia-400/15 text-fuchsia-300',
    AR: 'bg-emerald-400/15 text-emerald-300',
  }[role] || 'bg-zinc-700 text-zinc-300')
  const awards = [
    {
      title: 'Orange Cap',
      subtitle: 'Highest run getter',
      player: season.awards.orangeCap,
      detail: (player) => `${player.runs.toLocaleString()} runs · ${player.innings} innings · Avg ${player.battingAverage.toFixed(1)} · SR ${player.strikeRate.toFixed(1)}`,
    },
    {
      title: 'Purple Cap',
      subtitle: 'Highest wicket taker',
      player: season.awards.purpleCap,
      detail: (player) => `${player.wickets} wickets · ${player.overs} overs · Econ ${player.economy.toFixed(2)} · Best ${player.bestFigures}`,
    },
    {
      title: 'Tournament MVP',
      subtitle: 'Highest simulated match impact',
      player: season.awards.mvp,
      detail: (player) => `${player.impactPoints} impact · ${player.runs} runs · ${player.wickets} wickets`,
    },
    {
      title: 'Most Overpaid Player',
      subtitle: 'Lowest impact/Cr among buys ≥5 Cr',
      player: season.awards.mostOverpaid,
      detail: (player) => `${money(player.soldPrice)} paid · ${player.runs} runs · ${player.wickets} wickets · ${player.impactPoints} impact`,
    },
    {
      title: 'Best Value Steal',
      subtitle: 'Highest impact per Crore',
      player: season.awards.bestValue,
      detail: (player) => `${money(player.soldPrice)} paid · ${player.runs} runs · ${player.wickets} wickets · ${player.valuePerCrore.toFixed(1)} impact/Cr`,
    },
  ]

  return <section className="mx-auto max-w-7xl">
    {champion && <div className="mb-4 flex items-center gap-3 rounded-2xl border border-amber-300/25 bg-gradient-to-r from-amber-300/[.12] via-amber-300/[.05] to-transparent p-4 sm:p-5">
      <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-amber-300/15 text-amber-200"><Crown size={24} /></div>
      <div className="min-w-0 flex-1">
        <div className="text-[9px] font-black uppercase tracking-[.2em] text-amber-200">Auction champion</div>
        <div className="mt-1 flex min-w-0 items-center gap-2">
          {champion.franchise && <span className="shrink-0 rounded-md px-2 py-1 text-[9px] font-black" style={{ backgroundColor: champion.franchise.color, color: champion.franchise.accent }}>{champion.franchise.short}</span>}
          <h1 className="truncate text-base font-black sm:text-xl">{champion.manager.name} · {champion.franchise?.name || 'Independent XI'}</h1>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className="text-xl font-black tabular-nums text-amber-200 sm:text-2xl">{champion.finalTeamScore.toFixed(1)} <span className="text-xs text-amber-100/60">/ 100</span></div>
        <div className="text-[8px] font-bold uppercase tracking-widest text-zinc-500">Final score</div>
      </div>
    </div>}
    <div className="mb-4 grid grid-cols-2 rounded-xl border border-white/[.08] bg-white/[.025] p-1" role="tablist" aria-label="Results sections">
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={activeTab === id} onClick={() => setActiveTab(id)} className={`rounded-lg px-3 py-2.5 text-xs font-bold transition sm:text-sm ${activeTab === id ? 'bg-amber-300 text-zinc-950 shadow' : 'text-zinc-500 hover:text-zinc-200'}`}>{label}</button>)}
    </div>

    {activeTab === 'standings' && <>
      <div className="overflow-hidden rounded-2xl border border-white/[.08] bg-[#10151d]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[10px] sm:text-xs">
            <thead className="bg-black/20 text-[8px] font-bold uppercase tracking-widest text-zinc-600 sm:text-[9px]"><tr>
              <th className="px-3 py-3">Rank</th><th className="px-3 py-3">Franchise + Manager</th><th className="px-3 py-3 text-right">Playing XI <span className="text-zinc-700">/70</span></th><th className="px-3 py-3 text-right">Squad Balance</th><th className="px-3 py-3 text-right">Auction Efficiency <span className="text-zinc-700">/5</span></th><th className="px-3 py-3 text-right">Total <span className="text-zinc-700">/100</span></th>
            </tr></thead>
            <tbody className="divide-y divide-white/[.05]">{season.standings.map((row) => <tr key={row.managerId} className={row.rank === 1 ? 'bg-amber-300/[.035]' : ''}>
              <td className="whitespace-nowrap px-3 py-3 font-black text-amber-300">#{row.rank}</td>
              <td className="px-3 py-3"><div className="flex items-center gap-2">
                {row.franchise && <span className="rounded px-1.5 py-1 text-[8px] font-black" style={{ backgroundColor: row.franchise.color, color: row.franchise.accent }}>{row.franchise.short}</span>}
                <span className="min-w-0"><span className="block truncate font-bold text-zinc-100">{row.franchise?.name || 'Independent XI'}</span><span className="mt-0.5 block truncate text-[9px] text-zinc-500">{row.manager.name}</span></span>
              </div></td>
              <td className="px-3 py-3 text-right tabular-nums text-zinc-300">{row.playerRatingScore.toFixed(1)}</td>
              <td className="px-3 py-3 text-right tabular-nums text-zinc-300">Squad Balance: {row.balanceScore.toFixed(1)} / 25</td>
              <td className="px-3 py-3 text-right tabular-nums text-zinc-300">{row.auctionEfficiencyScore.toFixed(1)}</td>
              <td className="px-3 py-3 text-right font-black tabular-nums text-amber-200">{row.finalTeamScore.toFixed(1)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>
      <div className="mt-6">
        <div className="mb-2"><h2 className="text-sm font-extrabold">Season Awards</h2></div>
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3">{awards.map((award) => <SeasonAward key={award.title} {...award} />)}</div>
      </div>
    </>}

    {activeTab === 'squads' && <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">{season.squads.map((team) => <section key={team.managerId} className="rounded-2xl border border-white/[.08] bg-[#10151d] p-3">
      <div className="mb-2 flex items-center gap-2">
        {team.franchise && <span className="rounded-md px-2 py-1 text-[9px] font-black" style={{ backgroundColor: team.franchise.color, color: team.franchise.accent }}>{team.franchise.short}</span>}
        <div className="min-w-0 flex-1"><h2 className="truncate text-xs font-extrabold">{team.manager.name}</h2><p className="truncate text-[9px] text-zinc-600">{team.franchise?.name || 'Independent XI'} · {team.squad.length} players</p></div>
      </div>
      <div className="space-y-1">{team.squad.length ? team.squad.map((player) => <div key={player.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 px-2 py-1.5">
        <span className="flex min-w-0 items-center gap-1.5"><span className={`rounded px-1 py-0.5 text-[8px] font-black ${roleColor(player.role)}`}>{player.role}</span>{player.isOverseas && <span className="rounded bg-sky-400/10 px-1 py-0.5 text-[8px] font-black text-sky-300">OS</span>}<span className="truncate text-[10px] font-semibold">{player.name}</span></span>
        <span className="flex shrink-0 items-center gap-2 text-[10px] font-bold tabular-nums text-zinc-300">
          <span className="text-amber-200">RATING {player.rating}</span>
          <span>{money(player.soldPrice)}</span>
        </span>
      </div>) : <p className="py-3 text-center text-[10px] text-zinc-600">No players purchased.</p>}</div>
    </section>)}</div>}

    <button onClick={onBack} className="mx-auto mt-5 flex items-center gap-2 rounded-xl border border-white/10 px-5 py-2.5 text-xs font-bold hover:bg-white/[.05]"><ArrowUpRight size={15} /> Back to home</button>
  </section>
}

function SeasonAward({ title, subtitle, player, detail }) {
  return <article className="rounded-2xl border border-white/[.08] bg-[#10151d] p-3 sm:p-4">
    <div className="text-[9px] font-black uppercase tracking-[.18em] text-amber-300">{title}</div>
    <div className="mt-1 text-[9px] text-zinc-600">{subtitle}</div>
    {player ? <>
      <h3 className="mt-3 truncate text-xs font-extrabold sm:text-sm">{player.name}</h3>
      <p className="mt-1 truncate text-[9px] text-zinc-500">{player.managerName} · {player.franchise?.short || 'XI'}</p>
      <p className="mt-1 text-[9px] font-bold text-amber-100">{money(player.soldPrice)} paid</p>
      <p className="mt-2 border-t border-white/[.06] pt-2 text-[9px] leading-4 text-zinc-300">{detail(player)}</p>
    </> : <p className="mt-3 text-[10px] text-zinc-600">No player was available for this award.</p>}
  </article>
}

export default App
