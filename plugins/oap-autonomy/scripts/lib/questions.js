'use strict';
// Detects "permission to do the obvious next step" questions ("Do you want me to run the tests?", "¿Quieres que
// continúe?"). Biased towards false negatives: when a question mentions anything that needs a human (deleting data,
// production, credentials, money, security), it is never treated as trivial.

// Actions that are a natural part of a task.
const ACTION_ES = '(contin[uú]e|siga|proceda|avance|ejecute|lance|corra|pase|corrija|arregle|solucione|implemente|aplique|revise|compruebe|verifique|investigue|busque|pruebe|haga|a[nñ]ada|agregue|termine|complete|actualice|ajuste|repita)';
const ACTION_ES_1P = '(contin[uú]o|sigo|procedo|avanzo|ejecuto|lanzo|corro|paso|corrijo|arreglo|implemento|aplico|reviso|compruebo|verifico|investigo|busco|pruebo|hago|a[nñ]ado|agrego|termino|completo|actualizo|ajusto|repito)';
const ACTION_EN = '(continue|proceed|go ahead|keep going|carry on|run|execute|re-?run|fix|correct|implement|apply|review|check|verify|investigate|look into|try|test|add|finish|complete|update|adjust|retry|start)';

const TRIVIAL = [
  new RegExp(`\\b(quieres|quiere|quieren|deseas|desea|prefieres|prefiere|te parece( bien)?|le parece( bien)?)\\s+(que\\s+)?(yo\\s+)?(lo\\s+|la\\s+|los\\s+|las\\s+)?${ACTION_ES}`, 'i'),
  new RegExp(`(^|[¿\\s])(lo\\s+|la\\s+|los\\s+|las\\s+)?${ACTION_ES_1P}\\b[^?]{0,120}\\?`, 'i'),
  new RegExp(`\\b(do you want|would you like|want)\\s+me\\s+to\\s+${ACTION_EN}\\b`, 'i'),
  new RegExp(`\\b(shall|should)\\s+I\\s+${ACTION_EN}\\b`, 'i'),
  new RegExp(`\\b(may|can)\\s+I\\s+${ACTION_EN}\\b`, 'i'),
  /\b(ready|ok|okay)\s+(for me\s+)?to\s+(proceed|continue|go ahead)\b/i,
];

// Anything here means the question may be a real human decision.
const HUMAN_MARKERS = /\b(borr\w*|elimin\w*|delet\w*|remov\w*|drop\w*|truncat\w*|destru\w*|irreversib\w*|deshacer|undo|producci[oó]n|production|prod\b|main\b|master\b|credencial\w*|credential\w*|contrase[nñ]a|password|token|secret\w*|clave\w*|api key|permis\w*|permission\w*|segurid\w*|security|pag\w*|pay\w*|cost\w*|precio|price|factur\w*|invoice|client\w*|customer|usuario final|merge|push|deploy\w*|despleg\w*|publica\w*|publish\w*|env[ií]\w*|send\w*|email|correo|which|cu[aá]l|qu[eé] (opci[oó]n|prefieres|enfoque)|option|o bien|\bor\b)/i;

/**
 * Last question of a text (the sentence ending in "?" closest to the end, within the last 400 chars).
 * @param {string} text - assistant message
 * @returns {string|null} question, or null if the text does not end asking something
 */
function lastQuestion(text) {
  const tail = String(text || '').trim().slice(-400);
  if (!tail.includes('?')) return null;
  // Only when the question is at the end: a question in the middle followed by more content is rhetorical or answered.
  const afterLast = tail.slice(tail.lastIndexOf('?') + 1).trim();
  if (afterLast.length > 80) return null;
  const parts = tail.slice(0, tail.lastIndexOf('?') + 1).split(/(?<=[.!?:\n])\s+|\n/);
  return parts.filter((p) => p.trim()).pop().trim();
}

/**
 * Tell whether a question only asks permission for an obvious next step of the task.
 * @param {string} question - question text
 * @returns {boolean} true when trivial
 */
function isTrivialQuestion(question) {
  const q = String(question || '');
  if (!q.trim() || HUMAN_MARKERS.test(q)) return false;
  return TRIVIAL.some((re) => re.test(q));
}

/**
 * Tell whether an assistant message ends with a trivial permission question.
 * @param {string} text - assistant message
 * @returns {string|null} the trivial question, or null
 */
function endsWithTrivialQuestion(text) {
  const q = lastQuestion(text);
  return q && isTrivialQuestion(q) ? q : null;
}

/**
 * Tell whether every question of an AskUserQuestion call is trivial.
 * @param {object} toolInput - AskUserQuestion input {questions: [{question, options}]}
 * @returns {boolean} true only if there is at least one question and all are trivial
 */
function askIsTrivial(toolInput) {
  const qs = Array.isArray((toolInput || {}).questions) ? toolInput.questions : [];
  return qs.length > 0 && qs.every((q) => isTrivialQuestion(q && q.question)
    && !(q.options || []).some((o) => HUMAN_MARKERS.test(`${(o && o.label) || ''} ${(o && o.description) || ''}`)));
}

module.exports = { lastQuestion, isTrivialQuestion, endsWithTrivialQuestion, askIsTrivial, HUMAN_MARKERS };
