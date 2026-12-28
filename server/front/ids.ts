import { randomInt } from 'node:crypto';

const LETTERS = 'abcdefghjkmnpqrstvwxyz23456789';

export const ID = /^[a-z0-9]{8}$/;
export const newId = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
