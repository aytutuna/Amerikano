var I18n = (function () {
  let lang = 'en';
  let loc = 'en';
  let pref = 'auto';
  let nf = new Intl.NumberFormat('en');
  let rules = {};
  const RANKS = ['', 'ace', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king'];
  const PLURAL = ['', 'aces', 'twos', 'threes', 'fours', 'fives', 'sixes', 'sevens', 'eights', 'nines', 'tens', 'jacks', 'queens', 'kings'];
  const SUITS = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
  const cards = n => n === 1 ? '1 card' : n + ' cards';
  // n may arrive already formatted, so "1" counts as one too
  const chips = (n, shown) => String(n) === '1' ? '1 chip' : (shown === undefined ? n : shown) + ' chips';
  const ord = n => ['1st', '2nd', '3rd', '4th'][n - 1];
  const num = n => String(n).replace('-', '−');
  const lc = s => s.charAt(0).toLowerCase() + s.slice(1);

  const cap = s => s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);

  const en = {
    you: 'You',
    joker: 'Joker',
    rot: 'Turn your phone sideways',
    rank: v => RANKS[v.r],
    plural: v => PLURAL[v.r],
    suit: v => SUITS[v.s],
    card: (v, t) => v.r ? t('rank', v) + ' of ' + t('suit', v) : 'joker',
    short: v => v.r === 1 ? 'A' : v.r === 11 ? 'J' : v.r === 12 ? 'Q' : v.r === 13 ? 'K' : String(v.r),
    selected: 'selected',
    selSay: v => cap(v.card) + (v.on ? ' selected.' : ' not selected.'),
    posSay: v => cap(v.card) + ', position ' + v.n + ' of ' + v.of + '.',
    sortedSay: v => v.suit ? 'Sorted by suit.' : 'Sorted by rank.',

    task: v => {
      const s = v.task.en.replace(' + ', ' and ');
      return s[0].toUpperCase() + s.slice(1);
    },
    taskSub: v => v.task.tr,
    taskNone: 'Choosing a task',

    menu: 'Menu',
    score: 'Score',
    pot: v => 'Pot ' + v.n,
    gameOf: v => 'Game ' + v.n + ' of ' + v.of,
    lastGame: v => 'Last game ' + v.n + ' of ' + v.of,

    opened: 'Opened',
    away: 'Away',
    seat: v => v.name + ', ' + cards(v.n) + (v.turn ? ', playing' : '') + (v.opened ? ', opened' : '') + (v.away ? ', away' : '') + ', score ' + num(v.score),
    ptsShort: v => num(v.n) + ' pts',
    points: v => v.n === 1 ? '1 point' : num(v.n) + ' points',
    rackInfo: v => cards(v.n) + ', ' + v.pts + ' points',
    hand: 'Your hand',
    seatsLabel: 'Opponents',
    ctlLabel: 'Actions',
    pilesLabel: 'Piles',
    stock: v => 'Stock, ' + cards(v.n),
    stockDraw: v => 'Stock, ' + cards(v.n) + '. Draw a card',
    discardPile: v => v.card ? 'Discard pile, top card ' + v.card : 'Discard pile, empty',
    discardTake: v => 'Discard pile. Take the ' + v.card,
    discardPut: v => 'Discard pile. Discard the selected card',
    lipOpened: 'opened',

    noMelds: 'No melds on the table yet.',
    yourMelds: 'Your melds',
    theirMelds: v => v.name + '’s melds',
    meldSet: v => 'Set of ' + v.what,
    meldRun: v => 'Run of ' + v.what,
    meldJokers: 'jokers',
    meldAny: 'a meld',
    meldBy: v => v.label + ', ' + v.who,
    meldRange: v => RANKS[v.a > 13 ? v.a - 13 : v.a] + ' to ' + RANKS[v.b > 13 ? v.b - 13 : v.b],
    meldAdd: v => 'Add selected cards to ' + lc(v.label) + v.more,
    cardIn: v => cap(v.card) + ' in ' + lc(v.label),

    sortSuit: 'Sort by suit',
    sortRank: 'Sort by rank',
    moveLeft: 'Move left',
    moveRight: 'Move right',
    open: 'Open',
    finish: 'Finish',
    meld: 'New meld',
    discard: 'Discard',
    clear: 'Clear',

    st: {
      choose: 'Choose a task for this game.',
      chooseBot: v => v.name + ' is choosing a task.',
      draw: v => v.card ? 'Your turn. Draw from the stock or take the ' + v.card + '.' : 'Your turn. Draw a card from the stock.',
      bot: v => v.name + ' is playing.',
      claimBot: v => v.name + ' is deciding about the ' + v.card + '.',
      need: v => v.n === 1 ? 'You need 1 more card for this task.' : 'You need ' + v.n + ' more cards for this task.',
      needAra: v => v.n === 1 ? 'One more card has to fit into a meld.' : v.n + ' more cards have to fit into melds.',
      canOpen: 'You can open now.',
      canFinish: 'You can go out now.',
      ready: 'Add cards, lay a new meld, or discard one.',
      just: 'You opened. Discard a card to end your turn.',
      pickOne: 'Pick a card to discard.',
      over: 'Game over.',
      matchOver: 'Match over.'
    },

    err: {
      phase: 'Not now.',
      hand: 'Those cards are not in your hand.',
      opened: 'You have already opened.',
      match: 'Those cards do not make this task.',
      closed: 'Open first.',
      closedAra: 'You can only lay cards once your whole hand fits.',
      wait: 'You opened this turn. Lay more cards next turn.',
      short: 'A meld needs at least 3 cards.',
      shape: 'Those cards do not make a set or a run.',
      fit: 'Those cards do not fit that meld.',
      pick: 'Select a card first.',
      whole: 'Too many cards would be left over.',
      turn: 'It is not your turn.',
      offline: 'Reconnecting. Try again in a moment.',
      broke: 'You do not have enough chips for that gift.',
      blocked: 'You cannot send a gift to this player.',
      mute: 'You cannot type messages for now.',
      typedoff: 'Typed chat is off. You can turn it on in Settings.',
      banned: 'This account has been suspended.',
      other: 'That did not work.'
    },

    typeTitle: 'Set or run?',
    typeSet: 'Set',
    typeSetNote: 'Same rank, any suits',
    typeRun: 'Run',
    typeRunNote: 'Same suit, in order',
    cancel: 'Cancel',

    claimTitle: v => 'Take the ' + v.card + '?',
    claimBody: v => 'You put 1 chip in the pot and draw a penalty card from the stock. You can take ' + (v.left === 1 ? '1 more discard' : v.left + ' more discards') + ' this game.',
    costPill: '1 chip + 1 penalty card',
    take: 'Take',
    pass: 'Pass',
    close: 'Close',
    done: 'Done',
    on: 'On',
    off: 'Off',
    preview: v => cap(v.card),

    ev: {
      game: v => 'Game ' + v.n + '. ' + v.name + (v.you ? ' cut the deck.' : ' cuts the deck.'),
      keep: v => v.you ? 'You cut a joker and keep it.' : v.name + ' cut a joker and keeps it.',
      top: v => 'First discard: ' + v.card + '.',
      last: v => 'Last game, go out from hand. ' + (v.you ? 'You go' : v.name + ' goes') + ' first.',
      task: v => v.name + ' chose ' + v.task + '.',
      draw: v => v.you ? (v.card ? 'You drew the ' + v.card + '.' : 'You drew from the stock.') : v.name + ' drew from the stock.',
      take: v => (v.you ? 'You take' : v.name + ' takes') + ' the ' + v.card + ' from the discard pile.',
      claim: v => (v.you ? 'You take' : v.name + ' takes') + ' the ' + v.card + ' and a penalty card' + (v.pen ? ', the ' + v.pen : '') + '. 1 chip to the pot.',
      open: v => (v.you ? 'You opened' : v.name + ' opened') + ' with ' + v.melds + '.',
      lay: v => (v.you ? 'You laid ' : v.name + ' laid ') + v.melds + '.',
      add: v => (v.you ? 'You added ' : v.name + ' added ') + v.cards + ' to ' + v.label + '.',
      finish: v => (v.you ? 'You laid your hand: ' : v.name + ' laid their hand: ') + v.melds + '.',
      discard: v => (v.you ? 'You discarded the ' : v.name + ' discarded the ') + v.card + '.',
      out: v => v.you ? 'You went out.' : v.name + ' went out.',
      stockout: 'The stock ran out. No winner this game.',
      win: v => v.you ? 'You won the match.' : v.name + ' won the match.',
      yourTurn: 'Your turn.',
      claimOffer: v => 'Take the ' + v.card + '? Take or pass.',
      choose: 'Choose a task.'
    },

    start: {
      title: 'Amerikano',
      broken: 'Amerikano could not start. Please send a screenshot of this screen to support@alazy.app.',
      go: 'Training',
      goNote: 'Against bots, no chips',
      botTag: 'Bot',
      cont: 'Continue',
      saved: v => 'Game ' + v.n + ' of ' + v.of + ', ' + v.players + ' players',
      how: 'How to play',
      settings: 'Settings',
      rejoin: 'Rejoin',
      rejoinNote: v => 'Room ' + v.code
    },

    setup: {
      players: 'Players',
      games: 'Games',
      gamesNote: 'A multiple of the players, so everyone picks the task equally often.',
      level: 'Opponents',
      relaxed: 'Relaxed',
      relaxedNote: 'A friendly pace, with a few missed chances.',
      sharp: 'Sharp',
      sharpNote: 'They rarely miss a chance.',
      go: 'Start match',
      replace: 'Your saved match will be replaced.'
    },

    parents: {
      open: 'For parents',
      title: 'For parents',
      what: 'Amerikano is a card game for players aged 13 and over. People play at online tables, and chips are only for playing: they have no cash value.',
      chat: 'Typed chat at tables and between friends has a word filter, and emails, phone numbers and links are hidden for players under 18. It can be switched off in Settings.',
      buy: 'A minor\'s purchases need the store\'s family approval. On iPhone, turn on Ask to Buy in Family Sharing. On Android, turn on approvals in the family settings of Google Play. Chip packs are not sold to players under 18.',
      delete: 'To delete the account, open Settings and use the delete option, or write to us.',
      list: 'Purchases on this account',
      none: 'No purchases yet.',
      refunded: 'refunded',
      write: 'Write to support@alazy.app'
    },

    set: {
      title: 'Settings',
      out: 'Sign out',
      privacy: 'Privacy policy',
      terms: 'Terms of Use',
      sales: 'Purchase information',
      contact: 'Contact support',
      copy: 'Copy address',
      copied: 'Copied',
      contactNote: 'support@alazy.app. You can write in English or Turkish.',
      removal: 'To have content removed, or to send a court or official order, write to support@alazy.app with the subject "Removal request".',
      code: 'Show deletion code',
      codeNote: 'To have this guest account deleted, write to support and give this code. Only you can see it here.',
      lang: 'Language',
      auto: 'Follow device',
      region: 'Region',
      reg: { am: 'Americas', eu: 'Europe', tr: 'Turkey', mea: 'Middle East and Africa', ap: 'Asia-Pacific' },
      regionNote: 'Quick play, public tables and tournaments match you with players in your region. Friends and private tables work everywhere.',
      typed: 'Typed chat',
      typedNote: 'Shows what other players type at tables and private messages from friends. Phrases and emotes always work.',
      voice: 'Voice',
      voiceNote: 'Hear other players at tables and in calls, and talk with your microphone. Off turns voice off completely.',
      sound: 'Sound',
      haptics: 'Vibration',
      fourc: 'Four-colour suits',
      fourcNote: 'Spades black, hearts red, diamonds orange, clubs green.',
      speed: 'Training speed',
      slow: 'Slow',
      normal: 'Normal',
      fast: 'Fast',
      back: 'Card back',
      felt: 'Table felt',
      red: 'Red',
      blue: 'Blue',
      green: 'Green',
      graphite: 'Graphite',
      wine: 'Wine',
      walnut: 'Walnut',
      notes: 'Notifications',
      push: {
        on: 'Allow notifications',
        invite: 'Table invites',
        daily: 'Daily bonus',
        friend: 'Friend requests',
        week: 'Weekly leaderboard',
        dm: 'Messages',
        denied: 'Notifications are turned off for Amerikano in your device settings. Turn them on there to get any of these.'
      }
    },

    pause: {
      title: 'Paused',
      resume: 'Resume',
      how: 'How to play',
      settings: 'Settings',
      leave: 'Leave match',
      note: 'Your match is saved. Continue it from the lobby.',
      onlineNote: 'The match goes on without you. If you leave, your seat is played for you.',
      pubNote: 'Leaving a public table can cost chips, and after a few leaves in a week you wait before sitting down again.'
    },

    idle: {
      note: 'Your time ran out, so your seat is being played for you.',
      back: 'I\'m back'
    },

    choice: {
      pick: 'Pick a task',
      hint: 'Closest to your hand first.',
      away: v => v.n === 0 ? 'Ready' : v.n === 1 ? '1 card away' : v.n + ' cards away'
    },

    paper: {
      title: 'Score sheet',
      tabs: 'Score sheet views',
      scores: 'Scores',
      log: 'Log',
      game: 'Game',
      total: 'Total',
      chips: 'Chips',
      state: v => 'Game ' + v.n + ' of ' + v.of + '. The pot holds ' + chips(v.pot) + '.',
      none: 'No game has finished yet.',
      wentOut: 'went out',
      caption: 'Points per game, lowest total is best',
      emptyLog: 'Nothing has happened yet.'
    },

    round: {
      title: v => 'Game ' + v.n + ' over',
      next: 'Next game',
      result: 'See the result',
      task: v => 'Task: ' + v.task + '.',
      player: 'Player',
      hand: 'Hand',
      adj: 'Task',
      total: 'Total',
      cap: 'Points left in hand, the task bonus or penalty, and the running total',
      none: 'The stock ran out. Nobody won this game.',
      out: v => v.name + ' went out.',
      pot: v => (v.you ? 'You take ' : v.name + ' takes ') + chips(v.n) + ' from the pot.',
      adjOut: v => v.name + ' chose the task and went out, so 50 points come off.',
      adjNever: v => v.name + ' chose the task and never opened, so 50 points are added.',
      adjNone: v => v.name + ' chose the task. No bonus, no penalty.'
    },

    end: {
      won: v => v.you ? 'You won the match' : v.name + ' won the match',
      place: 'Place',
      player: 'Player',
      points: 'Points',
      chips: 'Chips',
      cap: 'Final places, points and chips',
      whole: v => v.you ? 'You had the lowest score and take the whole pot of ' + chips(v.pot) + '.' : v.name + ' had the lowest score and takes the whole pot of ' + chips(v.pot) + '.',
      split: v => (v.you ? 'You had the lowest score and take ' : v.name + ' had the lowest score and takes ') + chips(v.lowPay) + '. ' + (v.finYou ? 'You' : v.fin) + ' went out in the last game and ' + (v.finYou ? 'take ' : 'takes ') + chips(v.finPay) + '.',
      empty: v => (v.you ? 'You had' : v.name + ' had') + ' the lowest score. The pot was used up during the match, so there are no chips to share.',
      again: 'Play again',
      rematch: 'Rematch',
      rmLine: v => v.want + ' of ' + v.n + ' want a rematch. ' + v.s + ' s left.',
      rmFind: 'Finding players for the rematch.',
      lobby: 'Back to the lobby',
      change: v => v.n > 0 ? 'You won ' + chips(v.n, v.abs) + '.' : v.n < 0 ? 'You lost ' + chips(-v.n, v.abs) + '.' : 'You got your stake back.',
      xp: v => '+' + v.n + ' XP',
      level: v => 'Level ' + v.n + '!',
      tokens: v => '+' + pl(v.n, { one: '# token', other: '# tokens' }),
      bonus: v => '+' + chips(v.n),
      winnings: 'Your chips this match',
      scores: 'Score sheet',
      unit: v => 'Stake ' + v.stake + ': each unit in the pot is worth ' + chips(v.n, v.unit) + '.'
    },

    net: {
      title: 'Play online',
      createGo: 'Create table',
      joinGo: 'Join',
      invitedTitle: 'Join this table?',
      connecting: 'Connecting.',
      room: 'Room',
      hintHost: 'Invite your friends. Press Start when they are in, or open the table to other players.',
      hintGuest: 'Waiting for the host to start.',
      finding: v => v.n === 1 ? 'Finding a player for the last seat.' : 'Finding players for ' + v.n + ' seats.',
      looking: 'Looking',
      free: 'Free seat',
      arrived: v => v.name + ' sat down, level ' + v.n + '.',
      you: '(you)',
      start: 'Start',
      open: 'Open to others',
      leave: 'Leave',
      retry: 'Connection lost. Reconnecting.',
      waitNext: 'Waiting for the others.',
      err: {
        banned: 'This account has been suspended.',
        nocode: 'This invitation is no longer valid.',
        started: 'That match has already started.',
        full: 'That room is full.',
        starting: 'That tournament is starting. Try again in a moment.',
        taken: 'That code is in use. Try again.',
        auth: 'Your account could not be checked. Try again.',
        poor: 'You do not have enough chips for that.',
        debt: 'You owe chips after a refund, so you cannot sit at a table yet. Chips you collect go to that first.',
        fresh: v => 'Chips you bought in the last 72 hours cannot be used as a stake at friend tables until ' + v.until + '.',
        freshTest: 'Chips from a test purchase cannot be used as a stake at friend tables.',
        busy: 'You already have a seat at another table.',
        held: v => v.name + ' has a seat at another table, so the match cannot start yet.',
        elsewhere: 'You have a seat at another table, so this match cannot start. Leave that table first.',
        dealfail: 'The match could not start. Your chips were returned. Try again.',
        left: 'You left this match, so you cannot take your seat back.',
        cool: v => 'You left tables too often. You cannot sit at this table or a larger one for ' + v.n + ' min.',
        guest: 'Sign in with Apple or Google to do this.',
        level: v => 'You need level ' + v.n + ' to play at this table.',
        games: v => 'A friend table with a stake needs ' + v.n + ' finished matches at public tables. Play a few there first.',
        host: 'Only the host can start the match.',
        opts: 'Those match settings are not allowed.',
        openStake: 'A table opened to others is played at one of the public stakes.',
        stakeSeat: 'Someone at the table cannot play at that stake.',
        join: 'Join a room first.',
        lost: 'Could not connect. Check your connection and try again.',
        replaced: 'You joined this match from another window.',
        ended: 'The match has ended.',
        other: 'That did not work.'
      }
    },

    hall: {
      nocash: 'Chips are play money: they cannot be cashed out and nothing here can be won.',
      moveLink: 'How chips move',
      move: { title: 'How chips move', trade: 'Chips cannot be traded or sold between players.', gift: 'A gift costs chips and nobody receives them.', friends: 'At a friend table, chips move between the players seated at that table.', tokens: 'Tokens never become chips.' },
      rooms: 'Rooms',
      playing: v => v.n + ' playing',
      pick: 'Pick a room',
      finding: 'Finding players',
      all: 'See all',
      quickAt: v => 'Sits you at a ' + v.n + ' table',
      friendsNote: 'Create a table and invite friends',
      quick: 'Quick play',
      fill: 'The match starts as soon as every seat is taken.',
      stake: 'Stake',
      stakeAt: v => 'Stake ' + chips(v.n),
      stakeNote: v => 'At the start, ' + fmt(v.h) + ' chips are set aside: the most you can lose at this stake. What you do not lose is paid back when the match ends.',
      noStake: 'No chips at stake.',
      stakeHint: 'A multiple of 10. With 0, no chips are played for.',
      stakeBad: 'The stake must be a multiple of 10.',
      friends: 'Play with friends',
      locked: 'Locked',
      lockGuest: 'Sign in to play here',
      fee: v => 'Table fee ' + fmt(v.n) + (v.n === 1 ? ' chip' : ' chips'),
      minFee: v => 'Min ' + v.n + ' · fee ' + v.f,
      cool: v => 'Wait ' + v.n + ' min',
      level: v => 'Lv ' + v.n
    },

    cup: {
      tab: 'Tournaments',
      title: 'Pick a tournament',
      line: '8 players, 2 tables, then a final',
      prize: v => 'First prize ' + v.n,
      cap: 'Final places and points',
      table: 'Tournament',
      buy: v => 'Buy-in ' + v.n,
      seats: v => v.n + ' of 8 seats taken',
      prizes: 'Prizes',
      none: 'Places 5 to 8 win nothing.',
      place: v => ord(v.n),
      note: 'It starts as soon as all 8 seats are taken. Your buy-in is taken then; cancel now and nothing is taken.',
      round: { first: 'Round 1', final: 'Final' },
      through: 'Through to the final',
      out: 'Out after round 1',
      finished: v => 'You finished ' + ord(v.n) + '. Waiting for the other table.',
      outNote: v => 'You finished ' + ord(v.n) + ' at your table. Only the top two go through.',
      off: 'The tournament was cancelled. Your buy-in was returned.',
      starting: 'Starting...',
      won: v => v.you ? 'You won the tournament' : v.name + ' won the tournament',
      final: v => 'You finished ' + ord(v.n) + ' in the final.',
      yourPrize: 'Your prize',
      giveUp: 'Leave the tournament',
      leaveNote: 'Leaving gives up your place in the tournament and any prize. Your seat is played for you.'
    },

    nonet: {
      down: 'You are offline',
      downNote: 'Online tables need a connection. Training works without one.',
      retry: 'Try again',
      replaced: 'Open somewhere else',
      replacedNote: 'Amerikano is open on another device or window.',
      here: 'Play here'
    },

    signin: {
      lead: 'Sign in to keep your chips on all your devices.',
      leadGuest: 'Play right away with a guest account.',
      keep: v => 'Sign in to keep your progress. An Apple or Google account that has not been linked before gets ' + v.n + ' chips.',
      keepTitle: 'Keep your progress',
      apple: 'Sign in with Apple',
      google: 'Sign in with Google',
      guest: 'Continue as guest',
      note: 'A guest account stays on this device.',
      agree: 'By continuing you accept the [Terms of Use]. The [Privacy Policy] explains what the game keeps.',
      fail: 'That did not work. Try again.'
    },

    born: {
      title: 'Date of birth',
      why: 'This sets the rules for your age. It cannot be changed later.',
      day: 'Day',
      month: 'Month',
      year: 'Year',
      sure: v => 'You chose ' + v.date + '. Is that right?',
      yes: 'Yes',
      change: 'Change',
      young: 'This game is not for you yet.',
      locked: 'This account is on hold because of the date of birth given, and will be deleted after 30 days. If the date is wrong, a parent can write to support@alazy.app.',
      lockedId: v => 'Account number for support: ' + v.id + '. If this is a guest account, signing out loses it for good.'
    },

    pf: {
      title: 'Profile',
      level: v => 'Level ' + v.n,
      xp: 'Experience',
      xpOf: v => v.a + ' of ' + v.b + ' XP',
      chips: 'Chips',
      games: 'Matches',
      wins: 'Wins',
      daily: v => 'Daily bonus +' + v.n,
      claim: 'Claim',
      dailyTitle: 'Daily bonus',
      dailyDone: 'Come back tomorrow for more.',
      dailyNote: 'Miss a day and your streak goes back two days.',
      vipChips: v => 'VIP chips +' + v.n,
      vipDone: 'VIP chips collected today.',
      streakDay: v => 'Day ' + v.n,
      got: v => 'You got ' + chips(v.n) + '.',
      reroll: 'New name',
      limit: 'You have used all of today’s new names.',
      bailout: 'Top up to 1,000 chips',
      bailoutNote: 'You are low on chips. This is free once a day.',
      skin: 'Skin',
      eyes: 'Eyes',
      hair: 'Hair',
      acc: 'Extra',
      none: 'None',
      delete: 'Delete account',
      deleteAsk: 'This removes your profile, chips and stats for good. It cannot be undone.',
      deleteVip: 'Deleting your account does not cancel your VIP subscription. Cancel it in your App Store or Google Play subscription settings first. Your tokens and items are lost too.',
      deleteGo: 'Delete for good',
      keep: 'Keep my account',
      appleNote: 'Keep your chips and play on other devices.',
      linked: 'Signed in with Apple',
      linkedGoogle: 'Signed in with Google',
      taken: 'That Apple ID already has an account',
      takenGoogle: 'That Google account already has an account',
      takenAsk: 'Switch to that account? This guest account stays behind with everything on it.',
      takenLeft: v => 'Left behind. Chips: ' + v.c + '. Tokens: ' + v.t + '. Items: ' + v.i + '.',
      switch: 'Switch account',
      other: 'This account is already linked to another Apple ID.',
      otherGoogle: 'This account is already linked to another Google account.',
      reauth: 'Confirm with Apple to finish deleting. Press the button again.',
      reauthApple: 'This account needs Apple to confirm the deletion. Delete it from the iPhone app, or at amerikano.pages.dev after signing in with Apple.'
    },

    chat: {
      title: 'Quick chat',
      open: 'Chat',
      phrases: 'Phrases',
      emotes: 'Emotes',
      type: 'Message',
      hint: 'Say something',
      send: 'Send',
      log: 'Messages at this table',
      none: 'Nothing typed yet.',
      say: {
        hello: 'Hello!', luck: 'Good luck!', nice: 'Nice move!', thanks: 'Thanks!', oops: 'Oops!', hurry: 'Your turn, please.',
        wow: 'Wow!', close: 'So close!', sorry: 'Sorry!', rematch: 'Again?', well: 'Well played!', bye: 'Bye!'
      },
      emo: { smile: 'Smile', laugh: 'Laugh', wink: 'Wink', love: 'Love', gasp: 'Surprised', sad: 'Sad', angry: 'Angry', cheer: 'Hooray' },
      said: v => v.name + ': ' + v.what
    },

    dm: {
      open: 'Message',
      none: 'No messages yet.',
      you: 'You',
      older: 'Older messages',
      new: v => v.name + ' sent you a message.',
      slow: 'Slow down a little.',
      mute: 'You cannot type messages for now.',
      off: 'Typed chat is off. You can turn it on in Settings.',
      no: 'This message could not be sent.'
    },

    voice: {
      mic: { on: 'Microphone on. Tap to turn off.', off: 'Microphone off. Tap to turn on.' },
      spk: { on: 'Voice on. Tap to mute everyone.', off: 'Voice muted. Tap to listen.' },
      denied: 'The microphone is not allowed. You can allow it in your device settings.',
      fail: 'Voice could not connect.',
      mute: 'Mute voice',
      unmute: 'Unmute voice',
      call: 'Call',
      in: v => v.name + ' is calling.',
      calling: v => 'Calling ' + v.name + '.',
      talking: v => 'In a call with ' + v.name + '.',
      accept: 'Answer',
      decline: 'Decline',
      hang: 'Hang up',
      muteMe: 'Mute',
      end: {
        missed: 'No answer.', missedIn: 'Missed call.', declined: 'Call declined.', busy: 'Busy right now.', away: 'Not online.',
        no: 'This call could not be made.', slow: 'Wait a moment before calling again.', dropped: 'The call dropped.'
      },
      line: { missed: 'Missed call', missedMine: 'No answer', declined: 'Call declined' }
    },

    rep: { do: 'Report', done: 'Reported' },

    warn: {
      title: 'Before you send',
      text: 'Sharing contact details is up to you, but never share them with people you do not know. Chips cannot be traded between players or sold outside the chip packs in the shop. Report anyone who offers to trade them.',
      send: 'Send anyway',
      edit: 'Edit',
      note: 'Be careful with links and contact details from other players. Chips are sold only as chip packs in the shop, never between players.'
    },

    today: {
      title: 'Today', btn: 'Today',
      tab: { missions: 'Missions', wheel: 'Wheel', pass: 'Season' },
      spin: 'A free spin is ready',
      pass: 'Season rewards are waiting',
      done: v => v.n + ' of 3 missions done',
      loading: 'Loading.',
      failed: 'Today could not be loaded. Try again.'
    },
    mis: {
      match: 'Play matches',
      pick: 'Take discards',
      win: 'Win a match',
      hand: 'Finish hands first',
      final: 'Reach a tournament final',
      xp: v => '+' + v.n + ' season XP',
      paid: 'Paid',
      renew: v => 'Missions renew at ' + v.t + '.',
      off: 'Missions are not available right now.'
    },
    wheel: {
      spin: 'Spin',
      odds: 'The odds',
      line: 'A spin is free each day. Spins cannot be bought.',
      spun: 'Come back tomorrow for the next free spin.',
      label: 'The daily wheel',
      gotTokens: (v, t) => 'You got ' + t('shop.count', v) + '.',
      failed: 'The wheel did not turn. Try again.',
      off: 'The wheel is not available right now.'
    },

    ad: {
      watch: v => 'Watch an ad for ' + chips(v.n),
      spin: 'Watch an ad for one more spin',
      loading: 'Loading…',
      none: 'No ad right now, try again later.',
      late: 'Your reward is on its way.',
      checking: 'Checking your reward…',
      left: 'No ads left today. Come back tomorrow.',
      options: 'Privacy options'
    },
    inv: {
      title: 'Invite friends',
      line: 'You and a friend who joins with your link and plays a few matches both get free chips.',
      copy: 'Copy link',
      copied: 'Copied',
      share: 'Share',
      text: 'Come and play Amerikano with me.',
      paid: v => v.n + ' of ' + v.cap + ' invites completed.',
      frame: v => 'After ' + v.n + ' completed invites you get a special frame.',
      framed: 'You have the invite frame.'
    },
    wc: {
      won: 'Won a match',
      share: 'Share the win',
      text: 'I won a match of Amerikano.',
      failed: 'The card could not be shared.'
    },

    ach: {
      title: 'Achievements',
      count: v => v.a + ' of ' + v.n + ' earned',
      earned: 'Earned',
      todo: 'Not earned yet',
      guest: 'Sign in to collect them. Your progress is already counted.',
      off: 'Achievements are not available right now.',
      failed: 'Achievements could not be loaded. Try again.',
      k: {
        first_match: 'Finish your first match',
        first_win: 'Win a match',
        first_hand: 'Finish a hand first',
        matches_10: 'Finish 10 matches',
        matches_100: 'Finish 100 matches',
        matches_1000: 'Finish 1,000 matches',
        run_3: 'Win 3 matches in a row',
        run_5: 'Win 5 matches in a row',
        hands_100: 'Finish 100 hands first',
        first_cup: 'Play in a tournament',
        cup_final: 'Reach a tournament final',
        cup_win: 'Win a tournament',
        streak_7: 'Reach day 7 of the daily bonus',
        days_30: 'Play on 30 different days',
        level_10: 'Reach level 10',
        level_25: 'Reach level 25',
        level_50: 'Reach level 50',
        first_friend: 'Have a friend who has played 10 matches',
        friends_10: 'Have 10 friends who have played 10 matches',
        first_gift: 'Send a gift at a table'
      }
    },

    ps: {
      xp: 'Season XP', free: 'Free', prem: 'Premium',
      tier: v => 'Tier ' + v.n,
      claimAll: 'Claim all', claimed: 'Claimed', ready: 'Ready to claim', ahead: 'Not reached yet', locked: 'Premium only',
      done: 'Rewards claimed.',
      window: 'A month\'s rewards can be claimed until the 7th of the next month.',
      prev: v => 'Last month: ' + v.n + ' waiting', now: 'This month',
      until: v => 'Claim until ' + v.date,
      pass: 'Premium season pass',
      line: 'One month, for this season. It does not renew.',
      late: v => 'It ends with this month, on ' + v.date + '.',
      buy: v => 'Buy for ' + v.price,
      vip: 'Included with VIP', held: 'Premium pass active',
      failed: 'The season track could not be loaded. Try again.',
      title: { 1: 'Regular', 2: 'Veteran', 3: 'Master' }
    },

    shop: {
      title: 'Shop',
      count: v => pl(v.n, { one: '# token', other: '# tokens' }),
      tab: { chips: 'Chips', tokens: 'Tokens', frame: 'Frames', plate: 'Name plates', back: 'Card backs', felt: 'Felts', emote: 'Emotes', vip: 'VIP' },
      loading: 'Loading the shop.',
      buyFor: v => 'Buy ' + v.name + ' for ' + v.n,
      ask: v => 'Buy for ' + v.n + '?',
      yes: 'Buy',
      no: 'Cancel',
      wear: 'Wear',
      off: 'Take off',
      worn: 'Worn',
      owned: 'Owned',
      bought: v => 'You bought ' + v.name + '.',
      added: (v, t) => t('shop.count', v) + ' added.',
      failed: 'That did not work. Try again in a moment.',
      broke: 'You do not have enough tokens.',
      late: 'Your purchase went through, but the tokens are taking a moment to arrive.',
      android: 'Coming soon on Android',
      web: 'Buy tokens in the iPhone app',
      guest: 'Sign in to buy. Your chips and items go with you.',
      earn: (v, t) => 'Every online match you finish earns ' + t('shop.count', { n: v.n }) + ', up to ' + v.cap + ' a day. Today: ' + v.got + ' of ' + v.cap + '.',
      rule: 'Tokens only buy looks and never turn into chips. Chips are sold only as chip packs, to adults.',
      chipLine: 'For adults. Chips are play money: they cannot be cashed out and nothing here can be won.',
      chipCount: v => chips(v.n, fmt(v.n)),
      chipsAdded: v => chips(v.n, fmt(v.n)) + ' added.',
      chipsWeb: 'Buy chips in the iPhone app',
      deny: { minor: 'Chip packs are for adults.', closed: 'Chip packs are not available where you are.', refunds: 'Chip packs are no longer available for this account.' },
      sheet: {
        title: 'Before you pay',
        price: v => 'You are buying ' + v.name + ' for ' + v.price + ', tax included where it applies.',
        pay: 'Confirming the order obliges you to pay.',
        now: 'It is delivered at once. Once it has arrived, your right to withdraw from the purchase ends.',
        refund: 'Refunds are handled by the store you buy from. A refunded purchase is taken back: tokens you still hold are removed and VIP ends.',
        refundPass: 'Refunds are handled by the store you buy from. A refunded pass is taken back: premium rewards you have not claimed close, premium tokens you still hold are removed, and items and titles you claimed stay.',
        refundChips: 'Refunds are handled by the store. A refund takes the chips back. If you have already played them, your balance can drop below zero and you cannot sit at any table until it is repaid. After two refunds, chip packs are no longer sold to the account. Chips bought in the last 72 hours cannot be used at friend tables.',
        complain: 'Questions or complaints: support@alazy.app. In Turkey you can also apply to the consumer arbitration committee.',
        seller: 'Seller',
        info: 'Preliminary information form',
        contract: 'Distance sales contract',
        confirm: 'Confirm and pay'
      },
      emoNote: 'Each pack adds four emotes to the table chat, visible to everyone at the table.',
      pending: 'Waiting for approval. The tokens arrive once it is approved.',
      pendingChips: 'Waiting for approval. The chips arrive once it is approved.',
      pendingVip: 'Waiting for approval. VIP starts once it is approved.',
      pendingPass: 'Waiting for approval. The pass starts once it is approved.',
      askApple: 'A chip pack you bought could not be added to your account. To get your money back, ask Apple for a refund at reportaproblem.apple.com.',
      bonus: v => '+' + v.n + '%',
      popular: 'Popular',
      best: 'Best value',
      vip: {
        name: 'Amerikano VIP',
        length: 'Monthly subscription, 1 month',
        per: v => v.price + ' per month',
        badge: 'VIP badge at every table',
        frame: 'Animated gold frame',
        items: 'VIP name plate and card back',
        monthly: (v, t) => t('shop.count', { n: v.n }) + ' every month',
        chips: v => chips(v.n) + ' a month, in daily drops. A day you do not collect is lost.',
        pass: 'Premium season pass included',
        subscribe: 'Subscribe',
        restore: 'Restore purchases',
        manage: 'Manage subscription',
        until: v => 'VIP until ' + v.date,
        renew: 'Payment is charged to your Apple Account at confirmation. The subscription renews automatically every month unless it is cancelled at least 24 hours before the period ends. Manage or cancel it in your App Store account settings.',
        terms: 'Terms of Use',
        only: 'VIP only',
        web: 'Subscribe in the iPhone app',
        on: 'Welcome to VIP.',
        restored: 'Your purchases are up to date.'
      },
      sticker: v => 'Sticker ' + v.n,
      item: {
        'frame-brass': 'Brass ring', 'frame-laurel': 'Laurel wreath', 'frame-kilim': 'Kilim border', 'frame-moon': 'Crescent moon', 'frame-ember': 'Ember glow', 'frame-royal': 'Royal gold',
        'plate-oak': 'Oak', 'plate-copper': 'Copper', 'plate-kilim': 'Kilim', 'plate-night': 'Night', 'plate-gilt': 'Gilded',
        'back-lattice': 'Lattice', 'back-emerald': 'Emerald', 'back-amber': 'Amber', 'back-star': 'Star', 'back-sultan': 'Sultan',
        'felt-plum': 'Plum', 'felt-ink': 'Midnight', 'felt-copper': 'Copper', 'felt-teal': 'Teal', 'felt-kilim': 'Kilim',
        'emo-cafe': 'Coffeehouse', 'emo-luck': 'Good luck', 'emo-cheek': 'Cheeky', 'frame-gold': 'Golden halo', 'plate-vip': 'Velvet', 'back-vip': 'Brocade',
        'back-s1': 'Season card back', 'frame-s1': 'Season frame', 'felt-s1': 'Season felt', 'emo-s1': 'Season emotes', 'plate-s1': 'Season name plate', 'gift-s1': 'Season gift animation',
        'back-s2': 'Ember card back', 'frame-s2': 'Ember frame', 'felt-s2': 'Ember felt', 'emo-s2': 'Ember emotes', 'plate-s2': 'Ember name plate', 'gift-s2': 'Ember gift animation',
        'frame-m1': 'Plum frame', 'back-m1': 'Plum card back',
        'frame-ref': 'Invite frame',
        'frame-m2': 'Frost frame', 'back-m2': 'Frost card back'
      },
      emo: { tea: 'Tea', cezve: 'Coffee pot', baklava: 'Baklava', lamp: 'Lamp', eye: 'Evil eye', clover: 'Clover', shoe: 'Horseshoe', dice: 'Dice', shades: 'Cool', flame: 'Fire', zzz: 'Sleepy', clap: 'Applause' }
    },

    gift: {
      title: 'Send a gift',
      note: 'A gift costs chips and nobody receives them.',
      tea: 'Tea', sweet: 'Turkish delight', rose: 'Rose', crown: 'Crown',
      cost: v => chips(v.n),
      gifted: v => v.from + ' sent ' + v.to + ' a gift: ' + v.gift
    },

    pc: {
      title: 'Player',
      rate: 'Win rate',
      week: 'This week',
      add: 'Add friend',
      sent: 'Request sent',
      cancel: 'Cancel request',
      accept: 'Accept',
      decline: 'Decline',
      friends: 'You are friends',
      remove: 'Remove friend',
      block: 'Block',
      unblock: 'Unblock',
      cap: 'The friends list is full.',
      barred: 'You cannot add this player.'
    },

    fr: {
      tab: 'Friends',
      none: 'No friends yet. Tap a player at a table to add them.',
      online: 'Online',
      offline: 'Offline',
      requests: 'Requests',
      waiting: 'Waiting for an answer',
      blocked: 'Blocked',
      invite: 'Invite',
      invited: 'Invited',
      away: 'Not available',
      inviteFriends: 'Invite friends',
      guest: 'Friends, messages and friend tables need an account. Sign in to add friends.',
      inviteNote: 'Friends who are online can be invited to your table.',
      createFirst: 'Create a table to invite friends.',
      playing: 'Playing',
      at: { lobby: 'In the lobby', training: 'In training', table: 'At a table' },
      lateNote: v => v.name + ' invited you',
      invText: v => v.name + ' invites you to a table. Stake ' + chips(v.n) + '.',
      invFree: v => v.name + ' invites you to a table. No chips at stake.',
      join: 'Join',
      later: 'Later'
    },

    top: {
      tab: 'Leaderboard',
      week: 'This week',
      all: 'All time',
      league: 'League',
      note: 'Chips won this week. Resets every Monday.',
      none: 'Nobody has won chips this week yet.',
      you: 'You',
      level: v => 'Level ' + v.n
    },

    lg: {
      guest: 'Sign in to join the weekly league. Your matches already count.',
      off: 'Leagues are paused for now.',
      none: "Play a match to join this week's league.",
      tier: ['Bronze', 'Silver', 'Gold', 'Diamond'],
      title: v => v.tier + ' league',
      week: v => 'Week ' + v.n,
      ends: v => 'Ends in ' + v.d + ' d ' + v.h + ' h',
      rank: v => 'Your place: ' + v.n,
      need: v => 'Matches still needed this week to be ranked: ' + v.n,
      prizes: v => 'Places 1 to 3 win ' + v.a + ', ' + v.b + ' and ' + v.c + ' chips.',
      up: v => 'The top ' + v.k + ' move up a league.',
      down: v => 'The bottom ' + v.k + ' move down a league.',
      min: v => 'You need ' + v.n + ' matches in the week to be ranked.',
      last: v => 'Last week: #' + v.rank + ' of ' + v.size + ' in ' + v.tier + ' league.',
      lastNone: v => 'Last week you were not ranked in ' + v.tier + ' league.',
      lastPrize: v => 'You won ' + v.n + ' chips.',
      moved: ['You moved up a league.', 'You moved down a league.', 'You stayed in your league.'],
      top: 'Top three last week',
      badge: v => 'Top three, ' + v.tier + ', week ' + v.n,
      badges: v => 'Badges: ' + v.n
    },

    lim: {
      title: 'This month',
      until: v => 'Until ' + v.date
    },

    how: {
      title: 'How to play',
      intro: 'A rummy game for 3 to 5 players. A match is several games. Parts marked House rule are the way this app plays where families differ.',
      house: 'House rule',
      set: 'Set',
      run: 'Run',
      secs: [
        { h: 'The goal', p: [['Get rid of your cards before the others do. When a game ends, every card left in your hand counts against you. After the last game the pot is shared: the lowest total takes the larger part, and whoever went out in the last game takes the smaller part.']] },
        { h: 'A turn', p: [['Draw one card from the stock, or take the top card of the discard pile. Then lay melds if you may, and end your turn by discarding one card.']] },
        { h: 'Sets and runs', demo: true, p: [
          ['A set (küt) is three or more cards of one rank, in any suits. A run (seri) is three or more cards in order, all of one suit. A joker stands in for any card.'],
          ['The ace is low or high, but a run cannot turn the corner (king, ace, two). A joker stays where it is laid.', 1]
        ] },
        { h: 'The task and opening', p: [
          ['Before each game the cutter looks at their hand and picks a task, such as four pairs. You cannot lay anything until you open, which means laying exactly the melds the task asks for in one go. Each task is used once.'],
          ['The last game is always Arabitiş: nobody may lay anything until the whole hand fits into melds, with at most one card left to discard.'],
          ['After you open, you lay nothing more until your next turn. From then on you can add cards to any meld on the table and lay new melds.', 1]
        ] },
        { h: 'Taking a card out of turn', p: [['If you draw from the stock instead of taking the discard, the others may claim the card you left, except the player who threw it away. Whoever takes it also draws a penalty card (ceza kağıdı) and puts 1 chip in the pot. Nobody can claim more than 4 times in a game.', 1]] },
        { h: 'Points', p: [['Cards left in hand count 2 to 10 as printed, jack, queen and king 10, ace 11, joker 20.', 1], ['Whoever picked the task and goes out scores 50 less. If they never opened, they score 50 more. The lowest score is best.']] },
        { h: 'Chips', p: [
          ['Everyone puts 10 chips in the pot (kasa). Going out wins 5 chips. At the end the pot is split in three: two parts to the lowest score, one part to whoever went out in the last game.', 1],
          ['If the stock runs out, the game ends and nobody wins it.', 1]
        ] },
        { h: 'Credits', p: [['Avatar portraits by LimeZu (limezu.itch.io).']] }
      ]
    }
  };

  // Turkish suffixes follow vowel harmony, so names and card names get them by rule.
  const VOW = 'aeıioöuü';
  const low = s => s.toLocaleLowerCase('tr');
  const isV = ch => VOW.indexOf(low(ch)) >= 0;
  const four = v => v === 'a' || v === 'ı' ? 'ı' : v === 'e' || v === 'i' ? 'i' : v === 'o' || v === 'u' ? 'u' : 'ü';
  function lastV(s) {
    for (let i = s.length - 1; i >= 0; i--) if (isV(s[i])) return low(s[i]);
    return 'e';
  }
  const acc = s => isV(s[s.length - 1]) ? s + 'n' + four(lastV(s)) : s + four(lastV(s));
  const gen = s => s + '’' + (isV(s[s.length - 1]) ? 'n' : '') + four(lastV(s)) + 'n';
  const to = s => s + '’' + (isV(s[s.length - 1]) ? 'y' : '') + ('aıou'.indexOf(lastV(s)) >= 0 ? 'a' : 'e');
  const dat = s => /seri$/.test(s) ? s + 'ye' : s + 'e';
  const up = s => s.charAt(0).toLocaleUpperCase('tr') + s.slice(1);

  const TR_RANK = ['', 'as', 'ikili', 'üçlü', 'dörtlü', 'beşli', 'altılı', 'yedili', 'sekizli', 'dokuzlu', 'onlu', 'vale', 'kız', 'papaz'];
  const TR_POSS = ['', 'ası', 'ikilisi', 'üçlüsü', 'dörtlüsü', 'beşlisi', 'altılısı', 'yedilisi', 'sekizlisi', 'dokuzlusu', 'onlusu', 'valesi', 'kızı', 'papazı'];
  const TR_SUIT = { c: 'sinek', d: 'karo', h: 'kupa', s: 'maça' };
  const trCards = n => n + ' kağıt';

  const tr = {
    you: 'Sen',
    joker: 'Joker',
    rank: v => TR_RANK[v.r],
    plural: v => TR_RANK[v.r],
    suit: v => TR_SUIT[v.s],
    card: (v, t) => v.r ? t('suit', v) + ' ' + TR_POSS[v.r] : 'joker',
    short: v => v.r === 1 ? 'A' : v.r === 11 ? 'J' : v.r === 12 ? 'Q' : v.r === 13 ? 'K' : String(v.r),
    selected: 'seçili',
    selSay: v => up(v.card) + (v.on ? ' seçildi.' : ' seçimi kalktı.'),
    posSay: v => up(v.card) + ', sıra ' + v.n + ' / ' + v.of + '.',
    sortedSay: v => v.suit ? 'Renge göre sıralandı.' : 'Sayıya göre sıralandı.',

    task: v => v.task.tr,
    taskSub: v => low(v.task.tr) === v.task.gl ? '' : v.task.gl,
    taskNone: 'Görev seçiliyor',

    menu: 'Menü',
    score: 'Puan',
    pot: v => 'Kasa ' + v.n,
    gameOf: v => 'Oyun ' + v.n + ' / ' + v.of,
    lastGame: v => 'Son oyun ' + v.n + ' / ' + v.of,

    opened: 'El açtı',
    away: 'Uzakta',
    seat: v => v.name + ', ' + trCards(v.n) + (v.turn ? ', sırada' : '') + (v.opened ? ', el açtı' : '') + (v.away ? ', uzakta' : '') + ', ' + num(v.score) + ' puan',
    ptsShort: v => num(v.n) + ' p.',
    points: v => num(v.n) + ' puan',
    rackInfo: v => trCards(v.n) + ', ' + v.pts + ' puan',
    hand: 'Elin',
    seatsLabel: 'Rakipler',
    ctlLabel: 'Hamleler',
    pilesLabel: 'Desteler',
    stock: v => 'Deste, ' + trCards(v.n),
    stockDraw: v => 'Deste, ' + trCards(v.n) + '. Bir kağıt çek',
    discardPile: v => v.card ? 'Yerdeki deste, üstte ' + v.card : 'Yerdeki deste, boş',
    discardTake: v => 'Yerdeki deste. ' + up(acc(v.card)) + ' al',
    discardPut: 'Yerdeki deste. Seçili kağıdı at',
    lipOpened: 'el açtın',

    noMelds: 'Masada henüz küt ya da seri yok.',
    yourMelds: 'Senin küt ve serilerin',
    theirMelds: v => gen(v.name) + ' küt ve serileri',
    meldSet: v => up(v.what) + ' küt',
    meldRun: v => up(v.what) + ' seri',
    meldJokers: 'joker',
    meldAny: 'bir küt ya da seri',
    meldBy: v => v.label + ', ' + v.who,
    meldRange: v => TR_RANK[v.a > 13 ? v.a - 13 : v.a] + ' ile ' + TR_RANK[v.b > 13 ? v.b - 13 : v.b] + ' arası',
    meldAdd: v => 'Seçili kağıtları ' + dat(low(v.label)) + ' ekle' + v.more,
    cardIn: v => v.label + ' içinde ' + v.card,

    sortSuit: 'Renge göre sırala',
    sortRank: 'Sayıya göre sırala',
    moveLeft: 'Sola al',
    moveRight: 'Sağa al',
    open: 'El aç',
    finish: 'Bitir',
    meld: 'İndir',
    discard: 'At',
    clear: 'Temizle',

    st: {
      choose: 'Bu oyun için görevi seç.',
      chooseBot: v => v.name + ' görev seçiyor.',
      draw: v => v.card ? 'Sıra sende. Desteden çek ya da yerdeki ' + acc(v.card) + ' al.' : 'Sıra sende. Desteden bir kağıt çek.',
      bot: v => v.name + ' oynuyor.',
      claimBot: v => v.name + ', ' + acc(v.card) + ' alıp almayacağını düşünüyor.',
      need: v => 'Bu görev için ' + v.n + ' kağıt daha lazım.',
      needAra: v => v.n + ' kağıt daha küte ya da seriye girmeli.',
      canOpen: 'El açabilirsin.',
      canFinish: 'Eli bitirebilirsin.',
      ready: 'Kağıt ekle, yeni küt ya da seri indir, ya da bir kağıt at.',
      just: 'El açtın. Sırayı bitirmek için bir kağıt at.',
      pickOne: 'Atacağın kağıdı seç.',
      over: 'Oyun bitti.',
      matchOver: 'Maç bitti.'
    },

    err: {
      phase: 'Şimdi olmaz.',
      hand: 'Bu kağıtlar elinde değil.',
      opened: 'Eli zaten açtın.',
      match: 'Bu kağıtlar görevi tutmuyor.',
      closed: 'Önce el aç.',
      closedAra: 'Bir şey indirebilmen için bütün elin küt ve seri olmalı.',
      wait: 'Bu turda el açtın. Gerisini sonraki turda indir.',
      short: 'Küt ya da seri en az 3 kağıt olmalı.',
      shape: 'Bu kağıtlar küt ya da seri olmuyor.',
      fit: 'Bu kağıtlar oraya eklenemez.',
      pick: 'Önce bir kağıt seç.',
      whole: 'Elde çok fazla kağıt kalıyor.',
      turn: 'Sıra sende değil.',
      offline: 'Yeniden bağlanılıyor. Birazdan tekrar dene.',
      broke: 'Bu hediye için yeterli çipin yok.',
      blocked: 'Bu oyuncuya hediye gönderemezsin.',
      mute: 'Şu an mesaj yazamazsın.',
      typedoff: 'Yazılı sohbet kapalı. Ayarlar bölümünden açabilirsin.',
      banned: 'Bu hesap askıya alındı.',
      other: 'Bu işlem yapılamadı. Biraz sonra tekrar dene.'
    },

    typeTitle: 'Küt mü, seri mi?',
    typeSet: 'Küt',
    typeSetNote: 'Aynı sayı, her renkten',
    typeRun: 'Seri',
    typeRunNote: 'Aynı renk, sırayla',
    cancel: 'Vazgeç',

    claimTitle: v => up(acc(v.card)) + ' alır mısın?',
    claimBody: v => 'Alırsan kasaya 1 çip verir, desteden bir ceza kağıdı çekersin. Bu oyunda ' + (v.left === 1 ? 'bir kez' : v.left + ' kez') + ' daha alabilirsin.',
    costPill: '1 çip + 1 ceza kağıdı',
    take: 'Al',
    pass: 'Pas',
    close: 'Kapat',
    preview: v => up(v.card),
    done: 'Tamam',
    on: 'Açık',
    off: 'Kapalı',

    ev: {
      game: v => 'Oyun ' + v.n + '. ' + (v.you ? 'Desteyi sen kesiyorsun.' : v.name + ' desteyi kesiyor.'),
      keep: v => v.you ? 'Joker çıktı, sende kalıyor.' : v.name + ' joker kesti, jokeri kendisi alıyor.',
      top: v => 'Yere açılan ilk kağıt: ' + v.card + '.',
      last: v => v.you ? 'Son oyun: elden bitiş. İlk sen oynuyorsun.' : 'Son oyun: elden bitiş. İlk ' + v.name + ' oynuyor.',
      task: v => v.you ? 'Sen ' + v.task + ' görevini seçtin.' : v.name + ' ' + v.task + ' görevini seçti.',
      draw: v => v.you ? (v.card ? up(acc(v.card)) + ' çektin.' : 'Desteden çektin.') : v.name + ' desteden çekti.',
      take: v => v.you ? 'Yerden ' + acc(v.card) + ' aldın.' : v.name + ' yerden ' + acc(v.card) + ' aldı.',
      claim: v => v.you ? 'Yerden ' + acc(v.card) + ' alıp ceza kağıdı çektin' + (v.pen ? ': ' + v.pen : '') + '. Kasaya 1 çip verdin.' : v.name + ' yerden ' + acc(v.card) + ' alıp ceza kağıdı çekti. Kasaya 1 çip verdi.',
      open: v => v.you ? 'El açtın: ' + v.melds + '.' : v.name + ' el açtı: ' + v.melds + '.',
      lay: v => v.you ? up(v.melds) + ' indirdin.' : v.name + ' ' + v.melds + ' indirdi.',
      add: v => v.one
        ? (v.you ? up(dat(v.label)) + ' ' + acc(v.one) + ' ekledin.' : v.name + ' ' + dat(v.label) + ' ' + acc(v.one) + ' ekledi.')
        : (v.you ? up(dat(v.label)) + ' şu kağıtları ekledin: ' + v.cards + '.' : v.name + ' ' + dat(v.label) + ' şu kağıtları ekledi: ' + v.cards + '.'),
      finish: v => v.you ? 'Elini indirdin: ' + v.melds + '.' : v.name + ' elini indirdi: ' + v.melds + '.',
      discard: v => v.you ? up(acc(v.card)) + ' attın.' : v.name + ' ' + acc(v.card) + ' attı.',
      out: v => v.you ? 'Oyunu bitirdin.' : v.name + ' oyunu bitirdi.',
      stockout: 'Deste bitti. Bu oyunu kimse kazanamadı.',
      win: v => v.you ? 'Maçı sen kazandın.' : v.name + ' maçı kazandı.',
      yourTurn: 'Sıra sende.',
      claimOffer: v => up(acc(v.card)) + ' alır mısın? Al ya da pas geç.',
      choose: 'Görev seç.'
    },

    start: {
      title: 'Amerikano',
      broken: 'Amerikano açılamadı. Lütfen bu ekranın görüntüsünü support@alazy.app adresine gönder.',
      cont: 'Devam et',
      go: 'Antrenman',
      goNote: 'Botlara karşı, çipsiz',
      botTag: 'Bot',
      saved: v => 'Oyun ' + v.n + ' / ' + v.of + ', ' + v.players + ' oyuncu',
      how: 'Nasıl oynanır',
      settings: 'Ayarlar',
      rejoin: 'Maça dön',
      rejoinNote: v => 'Oda ' + v.code
    },

    setup: {
      players: 'Oyuncular',
      games: 'Oyun sayısı',
      gamesNote: 'Oyuncu sayısının katı, böylece herkes görevi eşit sayıda seçer.',
      level: 'Rakipler',
      relaxed: 'Rahat',
      relaxedNote: 'Rahat oynarlar, ara sıra fırsat kaçırırlar.',
      sharp: 'Usta',
      sharpNote: 'Fırsatı pek kaçırmazlar.',
      go: 'Başla',
      replace: 'Kayıtlı maçın silinecek.'
    },

    parents: {
      open: 'Ebeveynler için',
      title: 'Ebeveynler için',
      what: 'Amerikano, 13 yaş ve üzeri oyuncular için bir kağıt oyunudur. Oyuncular çevrimiçi masalarda oynar; çipler yalnızca oynamak içindir ve nakit değeri yoktur.',
      chat: 'Masalardaki ve arkadaşlar arasındaki yazılı sohbette kelime filtresi vardır; 18 yaşından küçük oyuncular için e-posta adresleri, telefon numaraları ve bağlantılar gizlenir. Ayarlardan kapatılabilir.',
      buy: 'Küçük yaştaki oyuncuların satın alımları mağazanın aile onayından geçer. iPhone\'da Aile Paylaşımı\'ndan Satın Alma İsteği\'ni, Android\'de Google Play\'in aile ayarlarından onayları aç. Çip paketleri 18 yaşından küçük oyunculara satılmaz.',
      delete: 'Hesabı silmek için Ayarlar\'ı aç ve silme seçeneğini kullan ya da bize yaz.',
      list: 'Bu hesaptaki satın alımlar',
      none: 'Henüz satın alım yok.',
      refunded: 'iade edildi',
      write: 'support@alazy.app adresine yaz'
    },

    set: {
      title: 'Ayarlar',
      out: 'Çıkış yap',
      privacy: 'Gizlilik politikası',
      terms: 'Kullanım Koşulları',
      sales: 'Satın alma bilgileri',
      contact: 'Destekle iletişime geç',
      copy: 'Adresi kopyala',
      copied: 'Kopyalandı',
      contactNote: 'support@alazy.app. Türkçe veya İngilizce yazabilirsin.',
      removal: 'İçeriğin kaldırılmasını istemek veya bir mahkeme ya da resmî makam kararı iletmek için support@alazy.app adresine "Removal request" konusuyla yaz.',
      code: 'Silme kodunu göster',
      codeNote: 'Bu misafir hesabının silinmesi için destek ekibine yazıp bu kodu ver. Burada yalnızca sen görebilirsin.',
      lang: 'Dil',
      auto: 'Telefonun dili',
      region: 'Bölge',
      reg: { am: 'Amerika', eu: 'Avrupa', tr: 'Türkiye', mea: 'Orta Doğu ve Afrika', ap: 'Asya-Pasifik' },
      regionNote: 'Hızlı oyun, herkese açık masalar ve turnuvalar seni bölgendeki oyuncularla eşleştirir. Arkadaşlar ve özel masalar her yerde çalışır.',
      typed: 'Yazılı sohbet',
      typedNote: 'Diğer oyuncuların masada yazdıklarını ve arkadaşlarından gelen özel mesajları gösterir. Hazır sözler ve ifadeler her zaman çalışır.',
      voice: 'Sesli konuşma',
      voiceNote: 'Masada ve aramalarda diğer oyuncuları duyarsın, mikrofonunla konuşabilirsin. Kapalıyken sesli konuşma tamamen devre dışı kalır.',
      sound: 'Ses',
      haptics: 'Titreşim',
      fourc: 'Dört renkli işaretler',
      fourcNote: 'Maça siyah, kupa kırmızı, karo turuncu, sinek yeşil.',
      speed: 'Antrenman hızı',
      slow: 'Yavaş',
      normal: 'Normal',
      fast: 'Hızlı',
      back: 'Kart arkası',
      felt: 'Masa çuhası',
      red: 'Kırmızı',
      blue: 'Mavi',
      green: 'Yeşil',
      graphite: 'Grafit',
      wine: 'Şarap',
      walnut: 'Ceviz',
      notes: 'Bildirimler',
      push: {
        on: 'Bildirimlere izin ver',
        invite: 'Masa davetleri',
        daily: 'Günlük bonus',
        friend: 'Arkadaşlık istekleri',
        week: 'Haftalık sıralama',
        dm: 'Mesajlar',
        denied: 'Bildirimler cihazının ayarlarında Amerikano için kapalı. Bunlardan birini almak için oradan açman gerekir.'
      }
    },

    pause: {
      title: 'Duraklatıldı',
      resume: 'Oyuna dön',
      how: 'Nasıl oynanır',
      settings: 'Ayarlar',
      leave: 'Maçtan çık',
      note: 'Maçın kaydedildi. Lobiden devam edebilirsin.',
      onlineNote: 'Maç sensiz devam eder. Ayrılırsan senin yerine oynanır.',
      pubNote: 'Herkese açık masadan ayrılmak çipe mal olabilir; bir haftada birkaç kez ayrılırsan yeniden oturmak için beklemen gerekir.'
    },

    idle: {
      note: 'Süren doldu, senin yerine oynanıyor.',
      back: 'Geri döndüm'
    },

    choice: {
      pick: 'Bir görev seç',
      hint: 'Eline en yakın olan başta.',
      away: v => v.n === 0 ? 'Hazır' : v.n + ' kağıt eksik'
    },

    paper: {
      title: 'Puan kağıdı',
      tabs: 'Puan kağıdı sekmeleri',
      scores: 'Puanlar',
      log: 'Günlük',
      game: 'Oyun',
      total: 'Toplam',
      chips: 'Çip',
      state: v => 'Oyun ' + v.n + ' / ' + v.of + '. Kasada ' + v.pot + ' çip var.',
      none: 'Henüz biten oyun yok.',
      wentOut: 'bitirdi',
      caption: 'Oyun başına puanlar, en düşük toplam en iyisidir',
      emptyLog: 'Henüz bir şey olmadı.'
    },

    round: {
      title: v => v.n + '. oyun bitti',
      next: 'Sonraki oyun',
      result: 'Sonucu gör',
      task: v => 'Görev: ' + v.task + '.',
      player: 'Oyuncu',
      hand: 'El',
      adj: 'Görev',
      total: 'Toplam',
      cap: 'Elde kalan puan, görev indirimi ya da cezası ve toplam',
      none: 'Deste bitti. Bu oyunu kimse kazanamadı.',
      out: v => v.you ? 'Oyunu sen bitirdin.' : v.name + ' oyunu bitirdi.',
      pot: v => v.you ? 'Kasadan ' + v.n + ' çip aldın.' : v.name + ' kasadan ' + v.n + ' çip aldı.',
      adjOut: v => v.you ? 'Görevi sen seçip oyunu bitirdin, bu yüzden 50 puan düştü.' : v.name + ' görevi seçip oyunu bitirdi, bu yüzden 50 puan düştü.',
      adjNever: v => v.you ? 'Görevi sen seçtin ama hiç el açamadın, bu yüzden 50 puan eklendi.' : v.name + ' görevi seçti ama hiç el açamadı, bu yüzden 50 puan eklendi.',
      adjNone: v => v.you ? 'Görevi sen seçtin. İndirim de ceza da yok.' : v.name + ' görevi seçti. İndirim de ceza da yok.'
    },

    end: {
      won: v => v.you ? 'Maçı sen kazandın' : v.name + ' maçı kazandı',
      place: 'Sıra',
      player: 'Oyuncu',
      points: 'Puan',
      chips: 'Çip',
      cap: 'Son sıralama, puanlar ve çipler',
      whole: v => (v.you ? 'En düşük puanı sen yaptın ve ' : v.name + ' en düşük puanı yaptı ve ') + 'kasanın tamamını, ' + v.pot + ' çipi ' + (v.you ? 'aldın.' : 'aldı.'),
      split: v => (v.you ? 'En düşük puanı sen yaptın, ' + v.lowPay + ' çip aldın. ' : v.name + ' en düşük puanı yaptı, ' + v.lowPay + ' çip aldı. ') +
        (v.finYou ? 'Son oyunu sen bitirdin, ' + v.finPay + ' çip aldın.' : 'Son oyunu bitiren ' + v.fin + ' ' + v.finPay + ' çip aldı.'),
      empty: v => (v.you ? 'En düşük puanı sen yaptın' : v.name + ' en düşük puanı yaptı') + ', ama kasa maç sırasında boşaldı; paylaşılacak çip kalmadı.',
      again: 'Tekrar oyna',
      rematch: 'Rövanş',
      rmLine: v => v.n + ' kişiden ' + v.want + ' rövanş istiyor. ' + v.s + ' sn kaldı.',
      rmFind: 'Rövanş için oyuncu aranıyor.',
      lobby: 'Lobiye dön',
      change: v => v.n > 0 ? v.abs + ' çip kazandın.' : v.n < 0 ? v.abs + ' çip kaybettin.' : 'Masa değerin geri döndü.',
      xp: v => '+' + v.n + ' XP',
      tokens: v => '+' + v.n + ' jeton',
      level: v => v.n + '. seviye!',
      bonus: v => '+' + v.n + ' çip',
      winnings: 'Bu maçtaki çipin',
      scores: 'Puan kağıdı',
      unit: v => 'Masa değeri ' + v.stake + ': kasadaki her birim ' + v.unit + ' çip eder.'
    },

    net: {
      title: 'Çevrimiçi oyna',
      createGo: 'Masayı kur',
      joinGo: 'Katıl',
      invitedTitle: 'Bu masaya katılmak ister misin?',
      connecting: 'Bağlanılıyor.',
      room: 'Oda',
      hintHost: 'Arkadaşlarını davet et. Hepsi gelince başlat ya da masayı diğer oyunculara aç.',
      hintGuest: 'Odayı kuranın başlatması bekleniyor.',
      finding: v => v.n === 1 ? 'Son koltuk için oyuncu aranıyor.' : v.n + ' koltuk için oyuncu aranıyor.',
      looking: 'Aranıyor',
      free: 'Boş koltuk',
      arrived: v => v.name + ' oturdu, ' + v.n + '. seviye.',
      you: '(sen)',
      start: 'Başlat',
      open: 'Başkalarına aç',
      leave: 'Ayrıl',
      retry: 'Bağlantı koptu. Yeniden bağlanılıyor.',
      waitNext: 'Diğerleri bekleniyor.',
      err: {
        banned: 'Bu hesap askıya alındı.',
        nocode: 'Bu davet artık geçerli değil.',
        started: 'Bu maç çoktan başladı.',
        full: 'Oda dolu.',
        starting: 'Bu turnuva başlıyor. Birazdan tekrar dene.',
        taken: 'Bu kod kullanımda, tekrar dene.',
        auth: 'Hesabın doğrulanamadı. Tekrar dene.',
        poor: 'Bunun için yeterli çipin yok.',
        debt: 'İade sonrası çip borcun var, bu yüzden henüz bir masaya oturamazsın. Topladığın çipler önce borca gider.',
        fresh: v => 'Son 72 saatte satın aldığın çipler ' + v.until + ' tarihine kadar arkadaş masalarında masa değeri olarak kullanılamaz.',
        freshTest: 'Test satın alımından gelen çipler arkadaş masalarında masa değeri olarak kullanılamaz.',
        busy: 'Başka bir masada zaten koltuğun var.',
        held: v => v.name + ' başka bir masada oturuyor, bu yüzden maç henüz başlayamaz.',
        elsewhere: 'Başka bir masada koltuğun var, bu yüzden bu maç başlayamıyor. Önce o masadan ayrıl.',
        dealfail: 'Maç başlatılamadı. Çiplerin iade edildi. Tekrar dene.',
        left: 'Bu maçtan ayrıldığın için koltuğuna geri dönemezsin.',
        cool: v => 'Masalardan çok sık ayrıldın. ' + v.n + ' dk boyunca bu masaya ya da daha büyük bir masaya oturamazsın.',
        guest: 'Bunu yapmak için Apple veya Google ile giriş yap.',
        level: v => 'Bu masada oynamak için ' + v.n + '. seviye gerekir.',
        games: v => 'Masa değeri olan bir arkadaş masası için herkese açık masalarda ' + v.n + ' maç bitirmiş olman gerekir. Önce orada birkaç maç oyna.',
        host: 'Maçı yalnızca odayı kuran başlatabilir.',
        opts: 'Bu maç ayarları olmaz.',
        openStake: 'Başkalarına açılan masa, herkese açık masa değerlerinden birinde oynanır.',
        stakeSeat: 'Masadaki biri bu masa değerinde oynayamaz.',
        join: 'Önce bir odaya katıl.',
        lost: 'Bağlanılamadı. İnternetini kontrol edip tekrar dene.',
        replaced: 'Bu maça başka bir pencereden girdin.',
        ended: 'Maç sona erdi.',
        other: 'Bu işlem yapılamadı. Biraz sonra tekrar dene.'
      }
    },

    hall: {
      nocash: 'Çipler oyun parasıdır: nakde çevrilemez ve burada hiçbir şey kazanılamaz.',
      moveLink: 'Çipler nasıl el değiştirir',
      move: { title: 'Çipler nasıl el değiştirir', trade: 'Çipler oyuncular arasında takas edilemez ve satılamaz.', gift: 'Hediye çipe mal olur, çipi kimse almaz.', friends: 'Arkadaş masasında çipler, o masada oturan oyuncular arasında el değiştirir.', tokens: 'Jetonlar asla çipe dönüşmez.' },
      rooms: 'Odalar',
      playing: v => v.n + ' kişi oynuyor',
      pick: 'Bir oda seç',
      finding: 'Oyuncular aranıyor',
      all: 'Tümü',
      quickAt: v => v.n + ' masasına oturur',
      friendsNote: 'Masa kur, arkadaşlarını davet et',
      quick: 'Hızlı oyna',
      fill: 'Her koltuk dolunca maç başlar.',
      stake: 'Masa değeri',
      stakeAt: v => v.n + ' çip masa değeri',
      stakeNote: v => 'Maç başlarken ' + fmt(v.h) + ' çip ayrılır; bu, bu masada kaybedebileceğin en yüksek tutardır. Kaybetmediğin kısım maç bitince geri ödenir.',
      noStake: 'Masada çip yok.',
      stakeHint: '10’un katı olmalı. 0 olursa çip oynanmaz.',
      stakeBad: 'Masa değeri 10’un katı olmalı.',
      friends: 'Arkadaşlarla oyna',
      locked: 'Kilitli',
      lockGuest: 'Burada oynamak için giriş yap',
      fee: v => 'Masa ücreti: ' + fmt(v.n) + ' çip',
      minFee: v => 'En az ' + v.n + ' · masa ücreti ' + v.f,
      cool: v => v.n + ' dk bekle',
      level: v => v.n + '. sv'
    },

    cup: {
      tab: 'Turnuvalar',
      title: 'Bir turnuva seç',
      line: '8 oyuncu, 2 masa, sonra final',
      prize: v => 'Birincilik ödülü ' + v.n,
      cap: 'Son sıralama ve puanlar',
      table: 'Turnuva',
      buy: v => 'Katılım ' + v.n,
      seats: v => '8 koltuktan ' + v.n + ' tanesi dolu',
      prizes: 'Ödüller',
      none: '5. ile 8. sıra bir şey kazanmaz.',
      place: v => v.n + '.',
      note: 'Tüm 8 koltuk dolunca başlar. Katılım bedeli o zaman alınır; şimdi vazgeçersen hiçbir şey alınmaz.',
      round: { first: '1. tur', final: 'Final' },
      through: 'Finale yükseldin',
      out: '1. turda elendin',
      finished: v => 'Masanda ' + v.n + '. oldun. Diğer masa bekleniyor.',
      outNote: v => 'Masanda ' + v.n + '. oldun. Finale yalnızca ilk ikisi çıkar.',
      off: 'Turnuva iptal edildi. Katılım bedelin iade edildi.',
      starting: 'Başlıyor...',
      won: v => v.you ? 'Turnuvayı sen kazandın' : v.name + ' turnuvayı kazandı',
      final: v => 'Finalde ' + v.n + '. oldun.',
      yourPrize: 'Ödülün',
      giveUp: 'Turnuvadan çık',
      leaveNote: 'Çıkarsan turnuvadaki koltuğunu ve olası ödülü kaybedersin. Senin yerine oynanır.'
    },

    nonet: {
      down: 'Çevrimdışısın',
      downNote: 'Çevrimiçi masalar için bağlantı gerekir. Antrenman bağlantısız da çalışır.',
      retry: 'Tekrar dene',
      replaced: 'Başka yerde açık',
      replacedNote: 'Amerikano başka bir cihazda ya da pencerede açık.',
      here: 'Burada oyna'
    },

    signin: {
      lead: 'Çiplerini tüm cihazlarında korumak için giriş yap.',
      leadGuest: 'Misafir hesabıyla hemen oyna.',
      keep: v => 'İlerlemeni korumak için giriş yap. Daha önce bağlanmamış bir Apple veya Google hesabı ' + v.n + ' çip kazanır.',
      keepTitle: 'İlerlemeni koru',
      apple: 'Apple ile giriş yap',
      google: 'Google ile giriş yap',
      guest: 'Misafir olarak devam et',
      note: 'Misafir hesabı bu cihazda kalır.',
      agree: 'Devam ederek [Kullanım Koşulları]\'nı kabul etmiş olursun. [Gizlilik politikası] oyunun neleri sakladığını anlatır.',
      fail: 'Giriş yapılamadı. Biraz sonra tekrar dene.'
    },

    born: {
      title: 'Doğum tarihi',
      why: 'Yaşına uygun kuralları belirlemek için sorulur. Sonradan değiştirilemez.',
      day: 'Gün',
      month: 'Ay',
      year: 'Yıl',
      sure: v => 'Seçtiğin tarih: ' + v.date + '. Doğru mu?',
      yes: 'Evet',
      change: 'Değiştir',
      young: 'Bu oyun henüz sana göre değil.',
      locked: 'Verilen doğum tarihi nedeniyle bu hesap askıya alındı ve 30 gün sonra silinecek. Tarih yanlışsa bir ebeveyn support@alazy.app adresine yazabilir.',
      lockedId: v => 'Destek için hesap numarası: ' + v.id + '. Bu bir misafir hesabıysa çıkış yapmak onu kalıcı olarak kaybettirir.'
    },

    pf: {
      title: 'Profil',
      level: v => v.n + '. seviye',
      xp: 'Deneyim',
      xpOf: v => v.a + ' / ' + v.b + ' XP',
      chips: 'Çip',
      games: 'Maç',
      wins: 'Galibiyet',
      daily: v => 'Günlük bonus +' + v.n,
      claim: 'Al',
      dailyTitle: 'Günlük bonus',
      dailyDone: 'Daha fazlası için yarın gel.',
      dailyNote: 'Bir gün kaçırırsan seri iki gün geri gider.',
      vipChips: v => 'VIP çipleri +' + v.n,
      vipDone: 'Bugünkü VIP çiplerini aldın.',
      streakDay: v => v.n + '. gün',
      got: v => v.n + ' çip kazandın.',
      reroll: 'Yeni ad',
      limit: 'Bugünkü yeni ad hakkın bitti.',
      bailout: '1.000 çipe tamamla',
      bailoutNote: 'Çipin azaldı. Günde bir kez ücretsiz.',
      skin: 'Ten',
      eyes: 'Göz',
      hair: 'Saç',
      acc: 'Ekstra',
      none: 'Yok',
      delete: 'Hesabı sil',
      deleteAsk: 'Profilin, çiplerin ve istatistiklerin kalıcı olarak silinir. Geri alınamaz.',
      deleteVip: 'Hesabı silmek VIP aboneliğini iptal etmez. Önce App Store veya Google Play abonelik ayarlarından iptal et. Jetonların ve eşyaların da kaybolur.',
      deleteGo: 'Kalıcı olarak sil',
      keep: 'Hesabımı koru',
      appleNote: 'Çiplerini koru, başka cihazlarda oyna.',
      linked: 'Apple ile giriş yapıldı',
      linkedGoogle: 'Google ile giriş yapıldı',
      taken: 'Bu Apple kimliğinin zaten bir hesabı var',
      takenGoogle: 'Bu Google hesabının zaten bir hesabı var',
      takenAsk: 'O hesaba geçilsin mi? Bu misafir hesabı, üzerindekilerle birlikte geride kalır.',
      takenLeft: v => 'Geride kalanlar. Çip: ' + v.c + '. Jeton: ' + v.t + '. Eşya: ' + v.i + '.',
      switch: 'Hesaba geç',
      other: 'Bu hesap başka bir Apple kimliğine bağlı.',
      otherGoogle: 'Bu hesap başka bir Google hesabına bağlı.',
      reauth: 'Silmeyi bitirmek için Apple ile onayla. Düğmeye tekrar bas.',
      reauthApple: 'Bu hesabın silinmesi için Apple onayı gerekiyor. iPhone uygulamasından sil ya da Apple ile giriş yapıp amerikano.pages.dev adresinden sil.'
    },

    chat: {
      title: 'Hızlı sohbet',
      open: 'Sohbet',
      phrases: 'Sözler',
      emotes: 'İfadeler',
      type: 'Mesaj',
      hint: 'Bir şey yaz',
      send: 'Gönder',
      log: 'Bu masadaki mesajlar',
      none: 'Henüz bir şey yazılmadı.',
      say: {
        hello: 'Merhaba!', luck: 'İyi oyunlar!', nice: 'Güzel hamle!', thanks: 'Teşekkürler!', oops: 'Eyvah!', hurry: 'Sıra sende, hadi.',
        wow: 'Vay canına!', close: 'Ucu ucuna!', sorry: 'Pardon!', rematch: 'Bir daha?', well: 'Eline sağlık!', bye: 'Hoşça kal!'
      },
      emo: { smile: 'Gülümseme', laugh: 'Kahkaha', wink: 'Göz kırpma', love: 'Aşk', gasp: 'Şaşkın', sad: 'Üzgün', angry: 'Kızgın', cheer: 'Yaşasın' },
      said: v => v.name + ': ' + v.what
    },

    dm: {
      open: 'Mesaj',
      none: 'Henüz mesaj yok.',
      you: 'Sen',
      older: 'Eski mesajlar',
      new: v => v.name + ' sana bir mesaj gönderdi.',
      slow: 'Biraz yavaş.',
      mute: 'Şu an mesaj yazamazsın.',
      off: 'Yazılı sohbet kapalı. Ayarlar bölümünden açabilirsin.',
      no: 'Bu mesaj gönderilemedi.'
    },

    voice: {
      mic: { on: 'Mikrofon açık. Kapatmak için dokun.', off: 'Mikrofon kapalı. Açmak için dokun.' },
      spk: { on: 'Ses açık. Herkesi susturmak için dokun.', off: 'Ses kapalı. Dinlemek için dokun.' },
      denied: 'Mikrofon izni yok. Cihazının ayarlarından izin verebilirsin.',
      fail: 'Ses bağlanamadı.',
      mute: 'Sesini kapat',
      unmute: 'Sesini aç',
      call: 'Ara',
      in: v => v.name + ' arıyor.',
      calling: v => v.name + ' aranıyor.',
      talking: v => v.name + ' ile görüşüyorsun.',
      accept: 'Cevapla',
      decline: 'Reddet',
      hang: 'Kapat',
      muteMe: 'Sessize al',
      end: {
        missed: 'Cevap yok.', missedIn: 'Cevapsız arama.', declined: 'Arama reddedildi.', busy: 'Şu an meşgul.', away: 'Çevrimdışı.',
        no: 'Bu arama yapılamadı.', slow: 'Tekrar aramadan önce biraz bekle.', dropped: 'Arama koptu.'
      },
      line: { missed: 'Cevapsız arama', missedMine: 'Cevap yok', declined: 'Arama reddedildi' }
    },

    rep: { do: 'Şikâyet et', done: 'Şikâyet edildi' },

    warn: {
      title: 'Göndermeden önce',
      text: 'İletişim bilgilerini paylaşmak sana kalmış, ama tanımadığın kişilerle asla paylaşma. Çipler oyuncular arasında takas edilemez, mağazadaki çip paketleri dışında satılamaz. Çip takası öneren herkesi şikâyet et.',
      send: 'Yine de gönder',
      edit: 'Düzenle',
      note: 'Diğer oyuncuların gönderdiği bağlantılara ve iletişim bilgilerine dikkat et. Çipler yalnızca mağazadaki çip paketleriyle satılır, oyuncular arasında asla.'
    },

    today: {
      title: 'Bugün', btn: 'Bugün',
      tab: { missions: 'Görevler', wheel: 'Çark', pass: 'Sezon' },
      spin: 'Ücretsiz çevirme hakkın hazır',
      pass: 'Sezon ödülleri seni bekliyor',
      done: v => '3 görevden ' + v.n + ' tanesi tamam',
      loading: 'Yükleniyor.',
      failed: 'Bugün yüklenemedi. Tekrar dene.'
    },
    mis: {
      match: 'Maç oyna',
      pick: 'Yerden kağıt al',
      win: 'Bir maç kazan',
      hand: 'Elleri ilk bitir',
      final: 'Turnuva finaline çık',
      xp: v => '+' + v.n + ' sezon XP',
      paid: 'Alındı',
      renew: v => 'Görevler ' + v.t + ' saatinde yenilenir.',
      off: 'Görevler şu an kullanılamıyor.'
    },
    wheel: {
      spin: 'Çevir',
      odds: 'Olasılıklar',
      line: 'Çarkın olasılıkları yukarıda yazıldığı gibidir. Çevirme hakkı satın alınamaz.',
      spun: 'Bir sonraki ücretsiz çevirme için yarın gel.',
      label: 'Günlük çark',
      gotTokens: (v, t) => t('shop.count', v) + ' aldın.',
      failed: 'Çark dönmedi. Tekrar dene.',
      off: 'Çark şu an kullanılamıyor.'
    },

    ad: {
      watch: v => 'Reklam izle: ' + fmt(v.n) + ' çip',
      spin: 'Bir çevirme daha için reklam izle',
      loading: 'Yükleniyor…',
      none: 'Şu an reklam yok, biraz sonra tekrar dene.',
      late: 'Ödülün yolda.',
      checking: 'Ödülün kontrol ediliyor…',
      left: 'Bugün için reklam kalmadı. Yarın tekrar gel.',
      options: 'Gizlilik seçenekleri'
    },
    inv: {
      title: 'Arkadaşlarını davet et',
      line: 'Bağlantınla katılıp birkaç maç oynayan arkadaşın da sen de ücretsiz çip alırsınız.',
      copy: 'Bağlantıyı kopyala',
      copied: 'Kopyalandı',
      share: 'Paylaş',
      text: 'Gel, benimle Amerikano oyna.',
      paid: v => v.cap + ' davetten ' + v.n + ' tanesi tamamlandı.',
      frame: v => v.n + ' davet tamamlanınca özel bir çerçeve alırsın.',
      framed: 'Davet çerçeven sende.'
    },
    wc: {
      won: 'Bir maç kazandı',
      share: 'Zaferi paylaş',
      text: 'Amerikano’da bir maç kazandım.',
      failed: 'Kart paylaşılamadı.'
    },

    ach: {
      title: 'Başarılar',
      count: v => v.n + ' başarıdan ' + v.a + ' tanesi kazanıldı',
      earned: 'Kazanıldı',
      todo: 'Henüz kazanılmadı',
      guest: 'Almak için giriş yap. İlerlemen şimdiden sayılıyor.',
      off: 'Başarılar şu an kullanılamıyor.',
      failed: 'Başarılar yüklenemedi. Tekrar dene.',
      k: {
        first_match: 'İlk maçını bitir',
        first_win: 'Bir maç kazan',
        first_hand: 'Bir eli ilk bitir',
        matches_10: '10 maç bitir',
        matches_100: '100 maç bitir',
        matches_1000: '1.000 maç bitir',
        run_3: 'Üst üste 3 maç kazan',
        run_5: 'Üst üste 5 maç kazan',
        hands_100: '100 eli ilk bitir',
        first_cup: 'Bir turnuvada oyna',
        cup_final: 'Turnuva finaline çık',
        cup_win: 'Bir turnuva kazan',
        streak_7: 'Günlük bonusta 7. güne ulaş',
        days_30: '30 farklı günde oyna',
        level_10: '10. seviyeye ulaş',
        level_25: '25. seviyeye ulaş',
        level_50: '50. seviyeye ulaş',
        first_friend: '10 maç oynamış bir arkadaşın olsun',
        friends_10: '10 maç oynamış 10 arkadaşın olsun',
        first_gift: 'Masada hediye gönder'
      }
    },

    ps: {
      xp: 'Sezon XP', free: 'Ücretsiz', prem: 'Premium',
      tier: v => v.n + '. kademe',
      claimAll: 'Hepsini al', claimed: 'Alındı', ready: 'Alınmaya hazır', ahead: 'Henüz ulaşılmadı', locked: 'Yalnızca premium',
      done: 'Ödüller alındı.',
      window: 'Bir ayın ödülleri, sonraki ayın 7\'sine kadar alınabilir.',
      prev: v => 'Geçen ay: ' + v.n + ' bekliyor', now: 'Bu ay',
      until: v => v.date + ' tarihine kadar al',
      pass: 'Premium sezon kartı',
      line: 'Bir ay, bu sezon için. Yenilenmez.',
      late: v => 'Bu ayla birlikte, ' + v.date + ' tarihinde sona erer.',
      buy: v => v.price + ' karşılığında al',
      vip: 'VIP ile dahil', held: 'Premium kart etkin',
      failed: 'Sezon yolu yüklenemedi. Tekrar dene.',
      title: { 1: 'Müdavim', 2: 'Kıdemli', 3: 'Usta' }
    },

    shop: {
      title: 'Mağaza',
      count: v => pl(v.n, { other: '# jeton' }),
      tab: { chips: 'Çipler', tokens: 'Jetonlar', frame: 'Çerçeveler', plate: 'İsim levhaları', back: 'Kart arkaları', felt: 'Masa çuhaları', emote: 'İfadeler', vip: 'VIP' },
      loading: 'Mağaza yükleniyor.',
      buyFor: v => 'Satın al: ' + v.name + ', ' + v.n,
      ask: v => v.n + ' karşılığında alınsın mı?',
      yes: 'Satın al',
      no: 'Vazgeç',
      wear: 'Kullan',
      off: 'Çıkar',
      worn: 'Kullanımda',
      owned: 'Sende',
      bought: v => v.name + ' artık senin.',
      added: (v, t) => t('shop.count', v) + ' hesabına eklendi.',
      failed: 'İşlem tamamlanamadı. Biraz sonra tekrar dene.',
      broke: 'Yeterli jetonun yok.',
      late: 'Alışveriş tamamlandı, jetonların birazdan gelir.',
      android: 'Android için yakında',
      web: 'Jeton almak için iPhone uygulamasını kullan',
      guest: 'Satın almak için giriş yap. Çiplerin ve eşyaların seninle gelir.',
      earn: (v, t) => 'Bitirdiğin her çevrimiçi maç ' + t('shop.count', { n: v.n }) + ' kazandırır, günde en çok ' + v.cap + '. Bugün: ' + v.got + '/' + v.cap + '.',
      rule: 'Jetonla yalnızca görünüm eşyaları alınır; jeton asla çipe dönüşmez. Çipler yalnızca çip paketi olarak, yetişkinlere satılır.',
      chipLine: 'Yetişkinler içindir. Çipler oyun parasıdır: nakde çevrilemez ve burada hiçbir şey kazanılamaz.',
      chipCount: v => fmt(v.n) + ' çip',
      chipsAdded: v => fmt(v.n) + ' çip' + ' hesabına eklendi.',
      chipsWeb: 'Çip almak için iPhone uygulamasını kullan',
      deny: { minor: 'Çip paketleri yetişkinler içindir.', closed: 'Çip paketleri bulunduğun yerde sunulmuyor.', refunds: 'Bu hesap için çip paketleri artık sunulmuyor.' },
      sheet: {
        title: 'Ödemeden önce',
        price: v => v.name + ' için ' + v.price + ' ödeyeceksin; geçerli olduğu yerde vergiler dahildir.',
        pay: 'Siparişi onaylamak, ödeme yükümlülüğü doğurur.',
        now: 'Hemen teslim edilir. Teslim edildikten sonra cayma hakkın sona erer.',
        refund: 'İadeleri satın aldığın mağaza yapar. İade edilen alım geri alınır: elinde kalan jetonlar silinir ve VIP sona erer.',
        refundPass: 'İadeleri satın aldığın mağaza yapar. İade edilen kart geri alınır: henüz almadığın premium ödüller kapanır, elinde kalan premium jetonlar silinir; aldığın eşyalar ve unvanlar sende kalır.',
        refundChips: 'İadeleri mağaza yapar. İade, çipleri geri alır. Çipleri oynadıysan bakiyen sıfırın altına inebilir ve borç ödenene kadar hiçbir masaya oturamazsın. İki iadeden sonra hesaba çip paketi satılmaz. Son 72 saatte alınan çipler arkadaş masalarında kullanılamaz.',
        complain: 'Soru ve şikâyetler için: support@alazy.app. Türkiye’de ayrıca Tüketici Hakem Heyeti’ne başvurabilirsin.',
        seller: 'Satıcı',
        info: 'Ön bilgilendirme formu',
        contract: 'Mesafeli satış sözleşmesi',
        confirm: 'Onayla ve öde'
      },
      emoNote: 'Her paket masa sohbetine dört ifade ekler, masadaki herkes görür.',
      pending: 'Onay bekleniyor. Onaylanınca jetonlar gelir.',
      pendingChips: 'Onay bekleniyor. Onaylanınca çipler gelir.',
      pendingVip: 'Onay bekleniyor. Onaylanınca VIP başlar.',
      pendingPass: 'Onay bekleniyor. Onaylanınca sezon kartı başlar.',
      askApple: 'Satın aldığın çip paketi hesabına eklenemedi. Paranı geri almak için reportaproblem.apple.com adresinden Apple’dan iade iste.',
      bonus: v => '+' + v.n + '%',
      popular: 'Popüler',
      best: 'En avantajlı',
      vip: {
        name: 'Amerikano VIP',
        length: 'Aylık abonelik, 1 ay',
        per: v => v.price + ' / ay',
        badge: 'Her masada VIP rozeti',
        frame: 'Hareketli altın çerçeve',
        items: 'VIP isim levhası ve kart arkası',
        monthly: (v, t) => t('shop.count', { n: v.n }) + ' her ay',
        chips: v => 'Ayda ' + v.n + ' çip, günlük paylar hâlinde. Almadığın gün boşa gider.',
        pass: 'Premium sezon kartı dahil',
        subscribe: 'Abone ol',
        restore: 'Satın alımları geri yükle',
        manage: 'Aboneliği yönet',
        until: v => 'VIP ' + v.date + ' tarihine kadar',
        renew: 'Ödeme, onay anında Apple Hesabından alınır. Abonelik, dönem bitmeden en az 24 saat önce iptal edilmezse her ay kendiliğinden yenilenir. Aboneliği App Store hesap ayarlarından yönetebilir veya iptal edebilirsin.',
        terms: 'Kullanım Koşulları',
        only: 'Yalnızca VIP',
        web: 'iPhone uygulamasından abone ol',
        on: 'VIP’e hoş geldin.',
        restored: 'Satın alımların güncel.'
      },
      sticker: v => 'Çıkartma ' + v.n,
      item: {
        'frame-brass': 'Pirinç halka', 'frame-laurel': 'Defne çelengi', 'frame-kilim': 'Kilim kenar', 'frame-moon': 'Hilal', 'frame-ember': 'Kor', 'frame-royal': 'Sultan altını',
        'plate-oak': 'Meşe', 'plate-copper': 'Bakır', 'plate-kilim': 'Kilim', 'plate-night': 'Gece', 'plate-gilt': 'Yaldız',
        'back-lattice': 'Kafes', 'back-emerald': 'Zümrüt', 'back-amber': 'Kehribar', 'back-star': 'Yıldız', 'back-sultan': 'Sultan',
        'felt-plum': 'Erik', 'felt-ink': 'Gece mavisi', 'felt-copper': 'Bakır', 'felt-teal': 'Petrol', 'felt-kilim': 'Kilim',
        'emo-cafe': 'Kahvehane', 'emo-luck': 'Şans', 'emo-cheek': 'Cilveli', 'frame-gold': 'Altın hale', 'plate-vip': 'Kadife', 'back-vip': 'Brokar',
        'back-s1': 'Sezon kart arkası', 'frame-s1': 'Sezon çerçevesi', 'felt-s1': 'Sezon çuhası', 'emo-s1': 'Sezon ifadeleri', 'plate-s1': 'Sezon isim plakası', 'gift-s1': 'Sezon hediye animasyonu',
        'back-s2': 'Kor kart arkası', 'frame-s2': 'Kor çerçevesi', 'felt-s2': 'Kor çuhası', 'emo-s2': 'Kor ifadeleri', 'plate-s2': 'Kor isim plakası', 'gift-s2': 'Kor hediye animasyonu',
        'frame-m1': 'Erik çerçevesi', 'back-m1': 'Erik kart arkası',
        'frame-ref': 'Davet çerçevesi',
        'frame-m2': 'Ayaz çerçevesi', 'back-m2': 'Ayaz kart arkası'
      },
      emo: { tea: 'Çay', cezve: 'Cezve', baklava: 'Baklava', lamp: 'Lamba', eye: 'Nazar', clover: 'Yonca', shoe: 'Nal', dice: 'Zar', shades: 'Havalı', flame: 'Ateş', zzz: 'Uykulu', clap: 'Alkış' }
    },

    gift: {
      title: 'Hediye gönder',
      note: 'Hediye çipe mal olur, çipi kimse almaz.',
      tea: 'Çay', sweet: 'Lokum', rose: 'Gül', crown: 'Taç',
      cost: v => v.n + ' çip',
      gifted: v => v.from + ', ' + to(v.to) + ' ' + low(v.gift) + ' gönderdi'
    },

    pc: {
      title: 'Oyuncu',
      rate: 'Kazanma oranı',
      week: 'Bu hafta',
      add: 'Arkadaş ekle',
      sent: 'İstek gönderildi',
      cancel: 'İsteği geri çek',
      accept: 'Kabul et',
      decline: 'Reddet',
      friends: 'Arkadaşsınız',
      remove: 'Arkadaşlıktan çıkar',
      block: 'Engelle',
      unblock: 'Engeli kaldır',
      cap: 'Arkadaş listen dolu.',
      barred: 'Bu oyuncuyu ekleyemezsin.'
    },

    fr: {
      tab: 'Arkadaşlar',
      none: 'Henüz arkadaşın yok. Masada bir oyuncuya dokunarak ekleyebilirsin.',
      online: 'Çevrimiçi',
      offline: 'Çevrimdışı',
      requests: 'İstekler',
      waiting: 'Yanıt bekleyenler',
      blocked: 'Engellenenler',
      invite: 'Davet et',
      invited: 'Davet edildi',
      away: 'Ulaşılamıyor',
      inviteFriends: 'Arkadaşlarını davet et',
      guest: 'Arkadaşlar, mesajlar ve arkadaş masaları için bir hesap gerekir. Arkadaş eklemek için giriş yap.',
      inviteNote: 'Çevrimiçi arkadaşlar masana davet edilebilir.',
      createFirst: 'Arkadaş davet etmek için bir masa kur.',
      playing: 'Oynuyor',
      at: { lobby: 'Lobide', training: 'Antrenmanda', table: 'Bir masada' },
      lateNote: v => v.name + ' seni davet etti',
      invText: v => v.name + ' seni bir masaya davet ediyor. Masa değeri ' + v.n + ' çip.',
      invFree: v => v.name + ' seni bir masaya davet ediyor. Masada çip yok.',
      join: 'Katıl',
      later: 'Sonra'
    },

    top: {
      tab: 'Sıralama',
      week: 'Bu hafta',
      all: 'Tüm zamanlar',
      league: 'Lig',
      note: 'Bu hafta kazanılan çip. Her pazartesi sıfırlanır.',
      none: 'Bu hafta henüz kimse çip kazanmadı.',
      you: 'Sen',
      level: v => v.n + '. seviye'
    },

    lg: {
      guest: 'Haftalık lige katılmak için giriş yap. Maçların şimdiden sayılıyor.',
      off: 'Ligler şimdilik durduruldu.',
      none: 'Bu haftaki lige katılmak için bir maç oyna.',
      tier: ['Bronz', 'Gümüş', 'Altın', 'Elmas'],
      title: v => v.tier + ' lig',
      week: v => v.n + '. hafta',
      ends: v => v.d + ' g ' + v.h + ' sa sonra biter',
      rank: v => 'Yerin: ' + v.n,
      need: v => 'Sıralamaya girmek için bu hafta gereken maç sayısı: ' + v.n,
      prizes: v => '1. ile 3. yer sırasıyla ' + v.a + ', ' + v.b + ' ve ' + v.c + ' çip kazanır.',
      up: v => 'İlk ' + v.k + ' kişi bir üst lige çıkar.',
      down: v => 'Son ' + v.k + ' kişi bir alt lige düşer.',
      min: v => 'Sıralamaya girmek için haftada ' + v.n + ' maç oynaman gerekir.',
      last: v => 'Geçen hafta ' + v.tier + ' ligde ' + v.size + ' kişi arasında ' + v.rank + '. oldun.',
      lastNone: v => 'Geçen hafta ' + v.tier + ' ligde sıralamaya giremedin.',
      lastPrize: v => v.n + ' çip kazandın.',
      moved: ['Bir üst lige çıktın.', 'Bir alt lige düştün.', 'Ligin aynı kaldı.'],
      top: 'Geçen haftanın ilk üçü',
      badge: v => 'İlk üç, ' + v.tier + ', hafta ' + v.n,
      badges: v => 'Rozetler: ' + v.n
    },

    lim: {
      title: 'Bu ay',
      until: v => v.date + ' tarihine kadar'
    },

    how: {
      title: 'Nasıl oynanır',
      intro: '3 ile 5 kişilik bir rami oyunu. Bir maç birkaç oyundan oluşur. “Ev kuralı” yazan yerler, ailelerin farklı oynadığı konularda bu uygulamanın seçtiği yoldur.',
      house: 'Ev kuralı',
      set: 'Küt',
      run: 'Seri',
      secs: [
        { h: 'Amaç', p: [['Elindeki kağıtları diğerlerinden önce bitir. Oyun bitince elde kalan her kağıt sana puan yazar. Son oyundan sonra kasa paylaşılır: toplamı en düşük olan büyük payı, son oyunu bitiren küçük payı alır.']] },
        { h: 'Sıra', p: [['Desteden bir kağıt çek ya da yerdeki üstteki kağıdı al. Sonra elini açtıysan küt ve seri indirebilirsin. Sırayı bir kağıt atarak bitirirsin.']] },
        { h: 'Küt ve seri', demo: true, p: [
          ['Küt, aynı sayıdan, her renkten üç ya da daha fazla kağıttır. Seri, aynı renkten arka arkaya üç ya da daha fazla kağıttır. Joker her kağıdın yerine geçer.'],
          ['As hem en küçük hem en büyük kağıt olarak kullanılır, ama seri köşeyi dönemez (papaz, as, ikili). Joker indirildiği yerde kalır.', 1]
        ] },
        { h: 'Görev ve el açmak', p: [
          ['Her oyunda desteyi kesen oyuncu eline bakıp bir görev seçer, örneğin dört çift. El açana kadar hiçbir şey indiremezsin. El açmak, görevin istediği küt ve serileri tek seferde indirmektir. Her görev bir kez kullanılır.'],
          ['Son oyun hep Arabitiş’tir: bütün el küt ve seri olmadan kimse bir şey indiremez, atmak için en fazla bir kağıt kalabilir.'],
          ['El açtığın turda başka bir şey indiremezsin. Sonraki turdan başlayarak masadaki küt ve serilere kağıt ekleyebilir, yeni küt ve seri indirebilirsin.', 1]
        ] },
        { h: 'Sırası gelmeden almak', p: [['Yerdeki kağıdı almayıp desteden çekersen, diğer oyuncular senin bıraktığın kağıdı alabilir; kağıdı atan oyuncu geri alamaz. Alan oyuncu ayrıca bir ceza kağıdı çeker ve kasaya 1 çip koyar. Bir oyuncu bir oyunda en fazla 4 kez alabilir.', 1]] },
        { h: 'Puanlar', p: [['Elde kalan kağıtlar 2’den 10’a kadar üzerinde yazan sayı, vale, kız ve papaz 10, as 11, joker 20 puandır.', 1], ['Görevi seçen oyuncu oyunu bitirirse 50 puan düşer, hiç el açamazsa 50 puan eklenir. En düşük puan en iyisidir.']] },
        { h: 'Çipler', p: [
          ['Herkes kasaya 10 çip koyar. Oyunu bitiren kasadan 5 çip alır. Maç sonunda kasa üçe bölünür: iki payı en düşük puanlı oyuncu, bir payı son oyunu bitiren alır.', 1],
          ['Deste biterse oyun kimse kazanmadan sona erir.', 1]
        ] },
        { h: 'Teşekkürler', p: [['Avatar portreleri LimeZu’nun eseridir (limezu.itch.io).']] }
      ]
    }
  };

  const S = { en: en, tr: tr };

  // the languages that have a file; add a code here when its lang/ and names/ files land
  const CODES = ['en', 'tr', 'es', 'pt', 'fr', 'it', 'nl', 'de', 'pl', 'ru', 'uk', 'ar', 'hi', 'id', 'ja', 'ko', 'zh-Hans', 'zh-Hant'];
  const NAMES = {
    en: 'English', tr: 'Türkçe', es: 'Español', pt: 'Português (Brasil)', fr: 'Français', de: 'Deutsch', it: 'Italiano', nl: 'Nederlands', pl: 'Polski',
    ru: 'Русский', uk: 'Українська', ar: 'العربية', hi: 'हिन्दी', id: 'Bahasa Indonesia', ja: '日本語', ko: '한국어', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文'
  };
  // the region a language is formatted for; Arabic keeps Western digits, like the card numbers beside it
  const LOC = { es: 'es-419', pt: 'pt-BR', ar: 'ar-u-nu-latn' };
  const RTL = ['ar'];

  function find(tbl, key) {
    let o = tbl;
    for (const k of key.split('.')) {
      if (o == null) return undefined;
      o = o[k];
    }
    return o;
  }

  function t(key, v) {
    let s = find(S[lang], key);
    if (s === undefined) s = find(en, key);
    if (s === undefined) return key;
    if (typeof s === 'function') return s(v || {}, t);
    return s;
  }

  const fmt = n => nf.format(n);

  // picks the form Intl names for n: { one: '# carta', other: '# cartas' }, # is the number; ordinal: true for 1st, 2nd
  function pl(n, forms, ordinal) {
    const k = ordinal ? 'ordinal' : 'cardinal';
    const r = rules[k] || (rules[k] = new Intl.PluralRules(loc, { type: k }));
    return (forms[r.select(n)] || forms.other).replace('#', fmt(n));
  }

  function code(l) {
    const p = l.toLowerCase().split(/[-_]/);
    if (p[0] === 'zh') return p.includes('hans') ? 'zh-Hans' : p.some(x => ['hant', 'tw', 'hk', 'mo'].includes(x)) ? 'zh-Hant' : 'zh-Hans';
    return p[0] === 'in' ? 'id' : p[0];
  }

  function resolve(p) {
    if (CODES.includes(p)) return p;
    const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    return langs.map(code).find(c => CODES.includes(c)) || 'en';
  }

  function script(src) {
    return new Promise(res => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = s.onerror = () => { s.remove(); res(); };
      document.head.appendChild(s);
    });
  }

  const loading = {};

  function load(c) {
    // kept after a failure too, so a missing file is not asked for again
    if (!loading[c]) loading[c] = Promise.all(['lang/', 'names/'].map(d => script('js/' + d + c + '.js')));
    return loading[c];
  }

  function use(c) {
    lang = S[c] ? c : 'en';
    loc = LOC[lang] || lang;
    nf = new Intl.NumberFormat(loc);
    rules = {};
    const h = document.documentElement;
    h.lang = lang;
    h.classList.toggle('rtl', RTL.includes(lang));
    document.getElementById('rotx').textContent = t('rot');
  }

  // returns a promise while a language file is still coming in, nothing otherwise
  function set(p) {
    pref = p;
    const c = resolve(p);
    if (S[c]) return use(c);
    return load(c).then(() => { if (pref === p) use(c); });
  }

  // the terms or the privacy page in the language of the game; English and Turkish share a page, the others have their own
  function legal(page) {
    const base = 'https://amerikano.pages.dev/';
    if (lang === 'en' || !CODES.includes(lang)) return base + page + '.html';
    return lang === 'tr' ? base + page + '.html#tr' : base + 'legal/' + page + '-' + lang + '.html';
  }

  // the preliminary information form and the distance sales contract, in Turkish for Turkish and English for everyone else
  const sales = () => 'https://amerikano.pages.dev/legal/' + (lang === 'tr' ? 'sales-tr.html' : 'sales.html');

  return {
    legal: legal, sales: sales, t: t, set: set, add: (c, tbl) => { S[c] = tbl; }, cap: cap, num: num, fmt: fmt, pl: pl,
    pref: () => pref, lang: () => lang, loc: () => loc, codes: CODES, names: NAMES, S: S
  };
})();

var t = I18n.t;
