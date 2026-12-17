import { describe, expect, it } from 'vitest';
import { classifyMessageRules, mentionsMoney, requirementsFromTextRules } from '../src/ai/rules.js';

const topics = (t: string) => classifyMessageRules(t).topics.sort();

describe('message rules (fallback when AI is off)', () => {
  it('spots safety and always escalates it', () => {
    const r = classifyMessageRules('There are sparks coming from the socket next to the bed!');
    expect(r.safety).toBe(true);
    expect(r.needsRepair).toBe(true);
    expect(classifyMessageRules('My son slipped in the bathroom and is bleeding').safety).toBe(true);
  });

  it('does not treat harmless phrases as danger', () => {
    expect(classifyMessageRules('Is this a non-smoking room?').safety).toBe(false);
    expect(classifyMessageRules('I fell asleep and missed breakfast, is it still possible to eat?').safety).toBe(false);
  });

  it('spots money requests', () => {
    expect(classifyMessageRules('I was charged twice. Please give me my money back.').refund).toBe(true);
    expect(classifyMessageRules('Do you offer a discount for long stays?').refund).toBe(false);
  });

  it('classifies common requests', () => {
    expect(topics('The people next door are playing loud music.')).toEqual(['noise']);
    expect(topics('Our flight is delayed, we will arrive around 23:00.')).toEqual(['late_arrival']);
    expect(topics('Would it be possible to check in early, around 10am?')).toEqual(['early_checkin']);
    expect(topics('I think I left my phone charger in the room.')).toEqual(['lost_property']);
    expect(topics('What time is breakfast served?')).toEqual(['question']);
    expect(topics('The window in our room will not close and it is freezing.')).toEqual(['room_problem']);
    expect(topics('Housekeeping did not leave any towels and the bin is full.')).toEqual(['room_problem']);
  });

  it('only sends the repair person for things that are broken', () => {
    expect(classifyMessageRules('The shower has no hot water.').needsRepair).toBe(true);
    expect(classifyMessageRules('Housekeeping did not leave any towels.').needsRepair).toBe(false);
  });
});

describe('comment rules', () => {
  const booked = { roomType: 'double' as const, children: 0 };
  it('reads accessibility needs', () => {
    expect(requirementsFromTextRules('My father uses a wheelchair, so we need a room without stairs.', booked).stepFree).toBe(true);
  });
  it('understands "not the ground floor"', () => {
    const r = requirementsFromTextRules('Not on the ground floor please, I feel safer higher up.', booked);
    expect(r.avoidFloors).toEqual([1]);
    expect(r.stepFree).toBe(false);
  });
  it('reads floor wishes and party size', () => {
    expect(requirementsFromTextRules('Please put us on the top floor, we love the view.', booked).allowedFloors).toEqual([4]);
    expect(requirementsFromTextRules("I'm afraid of heights, so a low floor please.", booked).allowedFloors).toEqual([1, 2]);
    expect(requirementsFromTextRules('We are bringing our two kids, they will sleep in our room.', booked).minType).toBe('family');
    expect(requirementsFromTextRules('My wife is joining me after all.', { roomType: 'single', children: 0 }).minType).toBe('double');
  });
  it('ignores comments that do not affect the room', () => {
    expect(requirementsFromTextRules('Vegetarian breakfast please.', booked).affectsRoom).toBe(false);
    expect(requirementsFromTextRules('Could we have extra towels?', booked).affectsRoom).toBe(false);
  });
});

describe('money guard on replies', () => {
  it('catches any talk of refunds or freebies', () => {
    expect(mentionsMoney('We will refund your night.')).toBe(true);
    expect(mentionsMoney('Enjoy a complimentary breakfast!')).toBe(true);
    expect(mentionsMoney('Our technician is on the way.')).toBe(false);
  });
});
