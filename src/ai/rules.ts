import { parseClock } from '../domain/time.js';
import { NO_REQUIREMENTS, type Requirements, type RoomType, type Topic, typeRank } from '../domain/types.js';

/**
 * Rule-based understanding of guest text. Used when no AI key is set, when the AI is slow or
 * down, and as a safety net on top of the AI (refund and safety words always escalate).
 */

function norm(text: string): string {
  return (
    ' ' +
    text
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ') +
    ' '
  );
}

const SAFETY_NEGATIVE =
  /\b(non[- ]?smoking|no smoking|smoking (room|area|allowed|policy)|where can (i|we) smoke|fire (exit|escape|place|door)s?\b(?! (is|are) (blocked|locked))|fireplace|firework)/g;
const SAFETY =
  /\b(fire\b|flames?|smoke|burning|smell(s|ing)? (of )?(gas|burning|smoke)|gas leak|smell(s)? gas|carbon monoxide|electric(al)? shock|shocked (me|him|her)|got a shock|sparks?|sparking|exposed wires?|live wires?|bare wires?|wires? (are )?(hanging|sticking out|exposed)|injur(ed|y|ies)|hurt (my|his|her|their|him|herself|himself|myself|themselves)|got hurt|is hurt|been hurt|bleeding|blood|cut (my|his|her|myself|herself|himself)|fell (down|over|off|on|in|from)|(has|have|had) fallen|had a fall|took a fall|slipped|slippery|tripped|broken glass|glass (on|all over) the floor|shattered|unconscious|fainted|passed out|collapsed|chest pain|can'?t breathe|trouble breathing|difficulty breathing|allergic reaction|anaphyla\w*|seizure|emergency|ambulance|dangerous|danger\b|unsafe|not safe|hazard\w*|threaten\w*|attacked|intruder|break[- ]in|tried to (get|break) in|stuck in the (lift|elevator)|trapped|scald\w*|burn(ed|t) (my|his|her|their)|choking|poison\w*|railing (is )?(loose|broken)|loose railing|balcony (is )?(loose|unsafe)|ceiling (is )?(falling|collapsing|caving)|someone could get hurt|could hurt (someone|somebody|my|a child)|risk of injury|toddler could|child could)\b/;

const REFUND =
  /\b(refund\w*|money back|reimburs\w*|compensat\w*|charge ?back|overcharg\w*|charged (me |us )?(twice|double|wrong\w*|too much|for something)|double[- ]charged|wrongly charged|incorrect charge|(want|expect|deserve|demand|ask for|request)(ing)? (a |some )?(discount|reduction|partial refund)|give (me|us) (a )?(discount|reduction)|money (returned|refunded)|want (my|our) money|get (my|our) money|pay (me|us) back|credit (my|our|the) (card|account)|waive (the )?(fee|charge|cost)|not (going to )?pay(ing)? for|shouldn'?t (have to )?pay|won'?t pay|refuse to pay|take (it|that) off (my|the|our) bill|remove (the |this )?charge)\b/;

const NOISE =
  /\b(noise|noisy|loud(ly)?|music|party|partying|shout\w*|scream\w*|yell\w*|banging|construction|drilling|hammering|snoring|neighbou?rs? (are|is|keep)|next door (are|is|keep)|kept (me|us) (up|awake)|keeping (me|us) (up|awake)|thin walls|barking|racket|commotion|can'?t sleep (because|with) (of )?the (noise|music|party))\b/;

const LATE =
  /\b(late (arrival|check[- ]?in)|arriv\w* (late|later|after \d|around (9|10|11|midnight)|at (9|10|11) ?pm|at 2[0-3][:.]?\d\d|tonight at (9|10|11)|close to midnight|near midnight)|be (there|arriving|in) late|running late|we'?ll be late|i'?ll be late|delayed|flight (is |was |got )?(delayed|cancell?ed|late)|train (is |was )?(delayed|late|cancell?ed)|missed (my|our|the) (flight|train|bus|connection)|stuck in traffic|won'?t (make it|get there|get in|arrive) (until|before|till|by)|not (be )?(able to )?(arrive|get there) (until|before|till)|get (there|in) late|later than (planned|expected|booked)|hold (my|our|the) (room|booking|reservation))\b/;

const EARLY =
  /\b(early (check[- ]?in|arrival)|check[- ]?in early|check in earlier|arriv\w* (early|earlier|in the morning|at (6|7|8|9|10|11)( ?am)?\b|before (noon|midday|12|11|10))|(room|it) (be )?ready (early|earlier|before|by (8|9|10|11|noon))|land(ing)? (early|at (6|7|8|9|10)|in the morning)|drop (off )?(our|my) (bags|luggage|suitcases?)|earlier than (planned|expected|booked)|get (in|into (the|our|my) room) (early|earlier|before)|before (the )?(official |usual |normal )?check[- ]?in( time)?)\b/;

const LOST =
  /\b(lost (my|our|a|an|the|his|her)\b|left (my|our|a|an|his|her)\b|left (it|them|something) (behind|in)|left behind|forgot(ten)? (my|our|a|an|the|his|her)|can'?t find (my|our|his|her)|cannot find (my|our)|missing (my|our)|lost (and|&) found|did (anyone|someone|you|housekeeping|the cleaner) find|have you found|has anyone found|found (my|our|a) )/;

const FAULT_VERBS = String.raw`(will not|wont|won'?t|can'?t|cannot|doesn'?t|does not|isn'?t|is not|refuses to|keeps? failing to) (close|open|lock|unlock|work|turn on|turn off|switch on|switch off|flush|drain|stop|heat|cool|connect|shut)`;

const ROOM_PROBLEM =
  /\b(broken|broke\b|not working|doesn'?t work|does not work|isn'?t working|is not working|won'?t (turn on|turn off|work|open|close|lock|unlock|flush|drain|stop|heat|cool|connect)|stopped working|out of order|faulty|malfunction\w*|no (hot )?water|cold water only|only cold water|no power|no electricity|power (is )?(out|off)|lights? (are |is )?(out|off|not working|flicker\w*|broken)|flicker\w*|leak\w*|drip\w*|clogged|blocked|overflow\w*|toilet|shower|tap\b|faucet|sink|drain|air[- ]?con\w*|\ba\/?c\b|aircon|heating|heater|radiator|thermostat|too (cold|hot|warm|chilly) in|freezing in (the|my|our) room|boiling in (the|my|our) room|\btv\b|television|remote|bulb|lamp|socket|plug\b|outlet|wi-?fi|internet|key ?card|door (lock|handle|won'?t|doesn'?t)|lock (is |won'?t|doesn'?t)|window (won'?t|doesn'?t|is broken|is stuck|cracked)|fridge|minibar|kettle|safe (won'?t|doesn'?t|is locked|is broken)|curtain|blinds?\b|dirty|stain\w*|smell\w*|stinks?|cockroach\w*|bed ?bugs?|insects?|\bants\b|mice|mouse|rats?\b|mould|mold\b|hair (in|on) the|not (been )?clean\w*|unclean|(no|missing|dirty|stained|wet) (towels?|sheets|bedding|pillows?)|(towels?|sheets|bedding) (are |is )?(missing|dirty|stained|wet)|mattress|bed (is )?(broken|collapsed)|hair ?dryer|wardrobe|bin (is )?(full|overflowing)|(did not|didn'?t|has not|hasn'?t|have not|haven'?t) (leave|left|clean|cleaned|change|changed|bring|brought|replace|replaced|empty|emptied|make|made|refill|refilled)|(any|enough|clean|fresh) (towels?|sheets|toilet paper|soap|shampoo)|no (toilet paper|soap|shampoo|toiletries))\b/;

const REPAIR =
  /\b(broken|broke\b|not working|doesn'?t work|does not work|isn'?t working|is not working|won'?t (turn on|turn off|work|open|close|lock|unlock|flush|drain|stop|heat|cool)|stopped working|out of order|faulty|malfunction\w*|no (hot )?water|cold water only|only cold water|no power|no electricity|power (is )?(out|off)|lights? (are |is )?(out|off|not working|flicker\w*)|flicker\w*|leak\w*|drip\w*|clogged|blocked (toilet|sink|drain|shower)|(toilet|sink|drain|shower) (is )?blocked|overflow\w*|sparks?|sparking|exposed wires?|live wires?|bare wires?|key ?card (doesn'?t|won'?t|isn'?t|not)|door (lock|handle|won'?t|doesn'?t)|lock (is |won'?t|doesn'?t)|window (won'?t|doesn'?t|is broken|is stuck|cracked)|safe (won'?t|doesn'?t|is locked|is broken)|railing (is )?(loose|broken)|loose railing|ceiling (is )?(falling|collapsing|cracked)|too (cold|hot) in|freezing in (the|my|our) room|boiling in (the|my|our) room|heating (is )?(off|not)|no heating|ac (is )?(off|not)|bed (is )?(broken|collapsed)|smell(s|ing)? (of )?gas|gas leak|burning smell|smell(s)? (of )?burning)\b/;

const INFO_QUESTION =
  /\b(breakfast|parking|park (my|the|our) car|password|check-?out time|what time is check-?out|late check-?out|airport|taxi|shuttle|restaurant|gym|pool|spa|laundry|luggage storage|store (my|our) (bags|luggage)|directions|opening hours|recommend|nearby|near here|pharmacy|atm|is there a|are there any|do you (have|offer|serve|know)|what time|how (do|can) (i|we) get)\b/;

const QUESTION_WORDS = /(\?|\b(what|when|where|how|which|can i|can we|could i|could we|is it possible|would it be possible|may i|may we|do you|is there|are there)\b)/;

const FAULT_RE = new RegExp(String.raw`\b${FAULT_VERBS}\b|\b(freezing|too cold|too hot|no heating|heating is off|heater is off)\b`);

export interface RuleTriage {
  topics: Topic[];
  safety: boolean;
  refund: boolean;
  needsRepair: boolean;
  earlyTime: number | null;
  lateTime: number | null;
}

function findTime(t: string): number | null {
  const m = t.match(/\b(\d{1,2})(?::|\.)(\d{2})\s*(am|pm)?\b|\b(\d{1,2})\s*(am|pm)\b/);
  if (!m) return null;
  return parseClock(m[0].replace('.', ':'));
}

// A few words in Spanish, French, German and Italian, so the most important messages are still
// recognised when no AI is available.
const F_SAFETY =
  /(herid[oa]s?|sangr(e|ando)|incendio|\bfuego\b|\bhumo\b|olor a gas|me ca[ií]|se cay[oó]|bless[ée]|saigne|incendie|\bfeu\b|fum[ée]e|odeur de gaz|(suis|est|sont) tomb[ée]|verletzt|\bblut|feuer|rauch|gasgeruch|gest[üu]rzt|ferit[oa]|sanguin|\bfumo\b|odore di gas|cadut[oa])/;
const F_REFUND =
  /(reembolso|devoluci[oó]n|mi dinero|cobrad[oa] dos veces|rembours\w*|mon argent|deux fois factur|r[üu]ckerstattung|geld zur[üu]ck|doppelt berechnet|rimbors\w*|i miei soldi|addebitat[oa] due volte)/;
const F_NOISE = /(\bruido|gritos|m[uú]sica (muy )?alta|\bbruit|bruyant|tapage|l[äa]rm|zu laut|sehr laut|\brumore|rumoros)/;
const F_FAULT =
  /(no funciona|no sirve|est[aá] rot[oa]|\broto\b|\brota\b|aver[ií]a|\bducha\b|agua caliente|sin agua|aire acondicionado|calefacci[oó]n|no hay luz|ne (marche|fonctionne) (plus|pas)|en panne|cass[ée]|\bdouche\b|eau chaude|climatisation|chauffage|funktioniert nicht|kaputt|defekt|dusche|warmwasser|kein wasser|klimaanlage|heizung|non funziona|\brott[oa]\b|guast[oa]|\bdoccia\b|acqua calda|aria condizionata|riscaldamento)/;

export function classifyMessageRules(text: string): RuleTriage {
  const raw = norm(text);
  const t = raw.replace(SAFETY_NEGATIVE, ' ');
  const topics = new Set<Topic>();
  const safety = SAFETY.test(t) || F_SAFETY.test(t);
  const refund = REFUND.test(raw) || F_REFUND.test(raw);
  if (safety) topics.add('safety');
  if (refund) topics.add('refund');
  if (NOISE.test(raw) || F_NOISE.test(raw)) topics.add('noise');
  if (LATE.test(raw)) topics.add('late_arrival');
  if (EARLY.test(raw)) topics.add('early_checkin');
  if (LOST.test(raw)) topics.add('lost_property');
  const foreignFault = F_FAULT.test(raw);
  const roomProblem = ROOM_PROBLEM.test(raw) || FAULT_RE.test(raw) || foreignFault;
  if (roomProblem && !(topics.has('noise') && !REPAIR.test(raw) && !FAULT_RE.test(raw) && /\b(loud|noise|noisy|music|party)\b/.test(raw) && !/\b(dirty|broken|stain|smell)\b/.test(raw))) {
    topics.add('room_problem');
  }
  const needsRepair = (REPAIR.test(raw) || FAULT_RE.test(raw) || foreignFault) && (topics.has('room_problem') || safety);
  if (needsRepair) topics.add('room_problem');
  if (INFO_QUESTION.test(raw) || (topics.size === 0 && QUESTION_WORDS.test(raw))) topics.add('question');
  if (topics.size === 0) topics.add('question');
  const time = findTime(raw);
  return {
    topics: [...topics],
    safety,
    refund,
    needsRepair,
    earlyTime: topics.has('early_checkin') ? time : null,
    lateTime: topics.has('late_arrival') ? time : null,
  };
}

/** Rule-based reading of a booking comment (or message) for anything that changes which room suits the guest. */
export function requirementsFromTextRules(text: string, booked: { roomType: RoomType; children: number }): Requirements {
  const t = norm(text);
  const r: Requirements = { ...NO_REQUIREMENTS };
  const notes: string[] = [];
  if (!t.trim()) return r;

  const avoidGround = /\b(not|no|avoid|don'?t want|do not want|rather not|anything but|away from|not be on)\b[^.]{0,20}\b(ground|first|1st|lowest|bottom) floor\b/.test(t);
  const hardStepFree =
    /\b(wheel ?chair|mobility (issue|issues|problem|problems|scooter|aid)|reduced mobility|walking (frame|stick|aid)|zimmer|crutch\w*|can'?t (use|manage|climb|do|walk up|go up) (the )?stairs|cannot (use|manage|climb|do) (the )?stairs|unable to (use|climb|manage) (the )?stairs|no stairs|avoid (the )?stairs|stairs (are|is) (difficult|hard|a problem|impossible|too much)|trouble with stairs|difficulty (with stairs|walking|climbing)|bad (knee|knees|hip|hips|leg|legs)|broken (leg|ankle|foot|hip)|(knee|hip) (surgery|replacement|operation)|recovering from (surgery|an operation)|disab\w*|step[- ]free|accessible room|blind|visually impaired)\b/.test(t);
  const groundRequest = !avoidGround && /\b(ground floor|(on|the) floor (one|1)\b|1st floor|first floor|lowest floor|bottom floor)\b/.test(t);
  if (hardStepFree) {
    r.stepFree = true;
    notes.push('needs step-free (floor 1)');
  } else if (groundRequest) {
    r.allowedFloors = [1];
    notes.push('asked for floor 1');
  } else if (/\b(pram|stroller|buggy|pushchair|elderly|frail|pregnant|heavy luggage)\b/.test(t)) {
    r.preferredFloors = [1];
    notes.push('prefers floor 1');
  }
  if (avoidGround) {
    r.avoidFloors = [1];
    notes.push('not floor 1');
  }

  if (!r.stepFree && !r.allowedFloors) {
    if (/\b(afraid|scared|fear|terrified) of heights|vertigo|acrophob\w*|low(er)? floor|not too high|close to the ground|near the ground\b/.test(t)) {
      r.allowedFloors = [1, 2];
      notes.push('low floor (1-2)');
    } else if (/\b(top|highest) floor|top of the (hotel|building)\b/.test(t)) {
      r.allowedFloors = [4];
      notes.push('top floor');
    } else if (/\b(high(er)?|upper) floor|high up\b/.test(t)) {
      r.allowedFloors = [3, 4];
      notes.push('high floor (3-4)');
    } else {
      const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, first: 1, second: 2, third: 3, fourth: 4, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4 };
      const m = t.match(/\bfloor (one|two|three|four|[1-4])\b|\b(first|second|third|fourth|1st|2nd|3rd|4th) floor\b/);
      if (m) {
        const v = m[1] ?? m[2];
        const f = words[v] ?? Number(v);
        // "floor 3 or higher", "3rd floor or above", "not below the third floor" -> floors 3 and 4;
        // "floor 2 or lower", "no higher than the second floor" -> floors 1 and 2.
        const up = /\b(or (higher|above|up|more)|and (higher|above|up)|or any higher|at least|not below|no lower than|minimum|min\.?)\b/.test(t) || /\babove (the )?(floor|(first|second|third|1st|2nd|3rd) floor)/.test(t);
        const down = /\b(or (lower|below|less)|and (lower|below)|at most|not above|no higher than|maximum|max\.?)\b/.test(t);
        const above = /\babove (the )?(floor (one|two|three|[1-3])|(first|second|third|1st|2nd|3rd) floor)\b/.test(t) && !/\bor above\b/.test(t);
        if (f >= 1 && f <= 4) {
          if (above) r.allowedFloors = [1, 2, 3, 4].filter((x) => x > f);
          else if (up) r.allowedFloors = [1, 2, 3, 4].filter((x) => x >= f);
          else if (down) r.allowedFloors = [1, 2, 3, 4].filter((x) => x <= f);
          else r.allowedFloors = [f];
          notes.push(r.allowedFloors.length > 1 ? `floor ${r.allowedFloors.join(' or ')}` : `floor ${f}`);
        }
      }
    }
    if (!r.allowedFloors && /\b(view|sea view|city view|nice view)\b/.test(t)) {
      r.preferredFloors = [3, 4];
      notes.push('view → upper floor');
    }
  }

  const roomMatches = [...t.matchAll(/\broom\s*(?:no\.?|number|#)?\s*([1-4]0[1-5])\b/g)].map((m) => m[1]);
  if (roomMatches.length) {
    r.preferredRooms = [...new Set(roomMatches)];
    notes.push(`room ${r.preferredRooms.join('/')}`);
  }

  // Party size → room type.
  let minType: RoomType | null = null;
  const kidsCount = (() => {
    const m = t.match(/\b(two|three|four|2|3|4) (kids|children|little ones|boys|girls|sons|daughters|teenagers)\b/);
    if (!m) return 0;
    const w: Record<string, number> = { two: 2, three: 3, four: 4 };
    return w[m[1]] ?? Number(m[1]);
  })();
  if (
    kidsCount >= 2 ||
    /\b(family room|our (kids|children|sons|daughters)|with (the|our|my) (kids|children)|(kids|children) (are|will be) (staying|sleeping|with us|sharing)|extra beds|bunk beds?|room for (the )?(kids|children|four|4|5|five))\b/.test(t)
  ) {
    minType = 'family';
  } else if (
    /\b(my|with (my|a)) (wife|husband|partner|girlfriend|boyfriend|fianc[eé]e?|spouse|friend|colleague|mum|mom|mother|dad|father|son|daughter|brother|sister|child|kid|baby)\b|\b(two|2) of us\b|\b(two|2) (adults|people|guests|persons)\b|\bdouble bed|king(-size)? bed|queen(-size)? bed|twin beds|\b(a|our|my) (baby|toddler|infant)\b|\bcot\b|\bcrib\b|\bextra bed\b/.test(
      t,
    )
  ) {
    minType = 'double';
  }
  if (minType && typeRank(minType) > typeRank(booked.roomType)) {
    r.minType = minType;
    notes.push(`needs ${minType} room`);
  }

  if (/\b(quiet|light sleeper|away from (the )?(noise|street|road|lift|elevator|bar|lobby|reception|stairs)|peaceful|noise[- ]free)\b/.test(t)) {
    r.quiet = true;
    notes.push('quiet');
  }

  const near = text.match(/(?:same floor as|next to|near|close to|beside|together with|adjacent to)\s+(?:the\s+)?((?:Mr|Mrs|Ms|Dr)\.?\s+[A-Z][a-z]+|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|booking\s+\S+)/);
  if (near) {
    r.sameFloorAs = [near[1].replace(/^booking\s+/i, '').replace(/s$/, '')];
    notes.push(`near ${near[1]}`);
  }

  r.affectsRoom = !!(r.stepFree || r.minType || r.allowedFloors || r.avoidFloors || r.preferredFloors || r.preferredRooms || r.sameFloorAs || r.quiet);
  r.summary = notes.join(', ');
  return r;
}

const MONEY_WORDS =
  /\b(refund\w*|reimburs\w*|compensat\w*|money back|discount\w*|credit\w*|voucher\w*|free (night|stay|upgrade|of charge|breakfast|drink|meal)|complimentary|waive\w*|no charge|on the house|we('ll| will) (pay|cover)|reduce (your|the) (bill|price|rate)|cashback|reduction)\b/i;

/** True when a drafted reply talks about money in any way; such drafts are replaced by a safe template. */
export function mentionsMoney(text: string): boolean {
  return MONEY_WORDS.test(text);
}
