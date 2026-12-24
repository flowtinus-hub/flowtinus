import { useSyncExternalStore } from 'react';

type Question = { answer: Promise<boolean>; settle: (confirmed: boolean) => void };

let question: Question | null = null;
const listeners = new Set<() => void>();

function setQuestion(next: Question | null) {
    question = next;
    listeners.forEach(listener => listener());
}

export function answerIdentity(confirmed: boolean) {
    const asked = question;
    setQuestion(null);
    asked?.settle(confirmed);
}

/** requests refused at the same time wait for one answer; with no dialog on the page nobody could give it */
export function confirmIdentity(): Promise<boolean> {
    if (listeners.size === 0) {
        return Promise.resolve(false);
    }
    if (question) {
        return question.answer;
    }
    let settle: Question['settle'] = () => {};
    const answer = new Promise<boolean>(resolve => (settle = resolve));
    setQuestion({ answer, settle });
    return answer;
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export const useIdentityAsked = () => useSyncExternalStore(subscribe, () => question !== null);
