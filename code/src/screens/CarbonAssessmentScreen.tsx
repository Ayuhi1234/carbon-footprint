import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, TextInput, StatusBar, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { X, Mic, Send, Share2 } from 'lucide-react-native';
import {
  carbonService, CarbonResult, CarbonSession, CarbonCategoryKey, CarbonApiNotReadyError, CARBON_CATEGORY_ORDER,
} from '../services/carbon';
import { profileService } from '../services/profile';
import { CARBON_CATEGORIES, formatKg, formatAssessed, formatPeriod, showCarbonError, bandMeaning, topSources, CO2E_EXPLAINED } from '../utils/carbon';
import { Field, Draft, FieldValue, UserContext, fieldsToAsk, buildAnswer, readNumber, matchOptions, prefixOptions, typingRules, tooShortMessage, otherQuestionHint, noMatchMessage, yesOrNo, QOption, applyServerQuestions } from '../utils/carbonQuestions';
import { showAlert } from '../utils/alert';
import { useTheme, makeStyles, lightColors } from '../theme';
import { TopicStepper, useCountUp, Confetti } from '../components/carbon/CarbonVisuals';
import { EarthBuddy, TypingDots } from '../components/carbon/EarthBuddy';
import { ShareSheet } from '../components/carbon/ShareSheet';
import { DrivingComparison } from '../components/carbon/CarbonExplain';
import { DecimalText } from '../components/carbon/DecimalText';
import { FootprintScale } from '../components/carbon/FootprintScale';

type Phase = 'loading' | 'intro' | 'starting' | 'chat' | 'sending' | 'result';
type LoggedAnswer = { field: Field; label: string; value: FieldValue; updated?: boolean };

const TOTAL = CARBON_CATEGORY_ORDER.length;

// Web Speech API (Chrome, Edge, Safari). Native gets a number pad and no in-app mic.
// TODO(native): add in-app voice with expo-speech-recognition (needs a dev build).
const SpeechRecognition: any = Platform.OS === 'web' && typeof window !== 'undefined'
  ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  : null;

const listLabels = (keys: CarbonCategoryKey[]) => {
  const labels = keys.map((k) => CARBON_CATEGORIES[k].label.toLowerCase());
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0] ?? '';
};

// Earth Buddy is the chatbot: its face is the avatar on every message. Only the
// newest ("live") message animates and talks; older ones stay still to keep long
// chats light.
function BotBubble({ children, live }: { children: React.ReactNode; live?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.botRow} accessibilityLiveRegion={live ? 'polite' : 'none'}>
      <EarthBuddy face size={34} animate={!!live} talking={!!live} />
      <View style={styles.botBubble}>{children}</View>
    </View>
  );
}

function SectionLabel({ category }: { category: CarbonCategoryKey }) {
  const styles = useStyles();
  const { colors, isDark } = useTheme();
  const c = CARBON_CATEGORIES[category];
  return (
    <View style={styles.sectionRow} accessibilityRole="header">
      <View style={[styles.sectionTile, { backgroundColor: isDark ? colors.surfaceAlt : c.bg }]}><c.Icon size={13} color={c.color} /></View>
      <Text style={[styles.sectionText, { color: c.color }]}>{c.label}</Text>
    </View>
  );
}

// Conversational assessment backed by the server-side interview session: six
// categories in the backend's fixed order. Each category is sent as soon as its
// fields are answered, so leaving part-way keeps progress and the user can carry
// on later. The sixth answer returns the calculated result.
export function CarbonAssessmentScreen({ navigation }: any) {
  const styles = useStyles();
  const { colors, isDark } = useTheme();
  // Android draws the app behind its navigation bar (edge-to-edge), so the bottom of the
  // chat adds the bar's height (0 when there is no bar). iOS keeps its own spacing.
  const insets = useSafeAreaInsets();
  const androidBar = Platform.OS === 'android' ? insets.bottom : 0;
  const [ctx, setCtx] = useState<UserContext>({});
  const [phase, setPhase] = useState<Phase>('loading');
  const [resumable, setResumable] = useState<CarbonSession | null>(null);
  const [category, setCategory] = useState<CarbonCategoryKey | null>(null); // the one the backend expects
  const [answered, setAnswered] = useState<CarbonCategoryKey[]>([]);
  const [resumedFrom, setResumedFrom] = useState<CarbonCategoryKey[]>([]); // answered on an earlier visit
  const [log, setLog] = useState<LoggedAnswer[]>([]); // sent this visit
  // Set while re-answering a topic that was already sent; resumeAt is the topic to go back to,
  // and resumeDraft the answers already given there, put back afterwards (KAR-633).
  const [editing, setEditing] = useState<{ category: CarbonCategoryKey; resumeAt: CarbonCategoryKey; resumeDraft: Draft } | null>(null);
  const [justChanged, setJustChanged] = useState<CarbonCategoryKey | null>(null); // for the "updated" message
  const [draft, setDraft] = useState<Draft>({}); // the current category, not sent yet
  // The answer taken back with "Change" in the topic being answered, so it can be kept (KAR-628).
  // rest: the answers after it in the same topic, taken back with it, so "Keep my old
  // answer" can put the whole topic back as it was (KAR-701).
  const [undone, setUndone] = useState<{ fieldKey: string; value: FieldValue; label: string; updated?: boolean; rest: Draft } | null>(null);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [result, setResult] = useState<CarbonResult | null>(null);
  // Typed answer waiting for the user to confirm one of the suggested options.
  const [suggest, setSuggest] = useState<{ fieldKey: string; text: string; options: QOption[]; message?: string; prompt?: string } | null>(null);
  // The question whose "6 or more" was tapped and now waits for the exact number (KAR-863).
  const [exactFor, setExactFor] = useState<string | null>(null);
  // Celebration shown on the result card (first result, lower footprint, goal reached).
  const [milestone, setMilestone] = useState<{ emoji: string; title: string; body: string } | null>(null);
  const [reducedKg, setReducedKg] = useState<number | null>(null); // for the share message
  const [cardBox, setCardBox] = useState<{ width: number; height: number } | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  // Where the result starts in the chat, and whether the chat has already been moved
  // there once: the result opens at its top, not at Share/Done at the bottom (KAR-1081).
  const resultShownRef = useRef(false);
  // The text box, and whether the last answer was typed: if so, the cursor goes back
  // into the box when the next question shows, so the user can keep typing (KAR-623).
  const inputRef = useRef<TextInput>(null);
  const refocusRef = useRef(false);
  const recRef = useRef<any>(null);
  // Set while a start or answer request is in flight, so a fast double tap
  // can't send the same topic twice (the backend would reject the second).
  const busyRef = useRef(false);

  // Personalise the conversation from the profile, and look for an interview to resume.
  useEffect(() => {
    profileService.getProfile()
      .then((p: any) => setCtx({
        firstName: (p?.name || '').trim().split(' ')[0] || undefined,
        city: p?.demographics?.city || p?.city || p?.address?.city || undefined,
        employment: p?.demographics?.employment || p?.employment || undefined,
      }))
      .catch(() => {});
    // The question list comes from the backend (one source of truth) before the chat
    // can start; if it can't be loaded, the copy bundled in the app is used.
    const questions = carbonService.getQuestions().then((q) => { if (q) applyServerQuestions(q); });
    const session = carbonService.getSession().then((s) => setResumable(s?.nextQuestion ? s : null));
    Promise.allSettled([questions, session]).finally(() => setPhase('intro'));
    return () => recRef.current?.stop?.();
  }, []);

  const toAsk = category ? fieldsToAsk(category, draft) : [];
  const drafted = toAsk.filter((f) => draft[f.key]);
  const current: Field | undefined = phase === 'chat' ? toAsk.find((f) => !draft[f.key]) : undefined;
  const lastIsFinal = category === CARBON_CATEGORY_ORDER[TOTAL - 1];

  const close = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('CarbonFootprint'));

  const clearComposer = () => { setInput(''); setInputError(null); setSuggest(null); setExactFor(null); };

  // Back to the start screen with an empty transcript.
  const resetToIntro = () => {
    setCategory(null);
    setResumable(null);
    setLog([]);
    setResumedFrom([]);
    setDraft({});
    setUndone(null);
    setEditing(null);
    setJustChanged(null);
    setPhase('intro');
  };

  // Starts a new interview, or resumes the one in progress. "Start over" abandons it first.
  const begin = async (fresh: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPhase('starting');
    try {
      if (fresh) await carbonService.abandonSession();
      const s = await carbonService.startSession();
      if (!s.nextQuestion) throw new Error('No question to ask');
      setCategory(s.nextQuestion.category);
      setAnswered(s.answeredCategories);
      setResumedFrom(s.answeredCategories);
      setLog([]);
      setDraft({});
      setUndone(null);
      setEditing(null);
      setJustChanged(null);
      setResumable(null);
      setPhase('chat');
    } catch (error) {
      showCarbonError("Couldn't start the assessment", error);
      setPhase('intro');
    } finally {
      busyRef.current = false;
    }
  };

  // After a rejected answer, line up with the step the backend is actually on.
  const resync = async () => {
    const s = await carbonService.getSession();
    if (!s?.nextQuestion) {
      resetToIntro();
      return;
    }
    setCategory(s.nextQuestion.category);
    setAnswered(s.answeredCategories);
    setDraft({});
    setUndone(null);
    setEditing(null);
    setPhase('chat');
  };

  const send = async (cat: CarbonCategoryKey, next: Draft, lastField: Field) => {
    const answer = buildAnswer(cat, next);
    if (!answer || busyRef.current) return;
    busyRef.current = true;
    setPhase('sending');
    try {
      const res = await carbonService.submitAnswer(cat, answer);
      const changing = answered.includes(cat);
      const entries: LoggedAnswer[] = fieldsToAsk(cat, next).map((field) => ({ field, label: next[field.key].label, value: next[field.key].value, updated: changing || next[field.key].updated || undefined }));
      if (changing) {
        // A changed answer replaces the old one where it was; the chat carries on from where it was.
        setLog((l) => {
          const at = l.findIndex((e) => e.field.category === cat);
          const rest = l.filter((e) => e.field.category !== cat);
          if (at < 0) return [...rest, ...entries];
          rest.splice(at, 0, ...entries);
          return rest;
        });
        setResumedFrom((r) => r.filter((c) => c !== cat));
        setEditing(null);
        setJustChanged(cat);
      } else {
        setLog((l) => [...l, ...entries]);
        setAnswered((a) => [...a, cat]);
        setJustChanged(null);
      }
      // After changing a finished topic, go back to the unfinished one with its answers kept.
      const restore = changing && editing && !res.completed && res.nextQuestion?.category === editing.resumeAt
        ? editing.resumeDraft
        : null;
      setDraft(restore ?? {});
      if (res.completed) {
        setResult(res.result);
        setCategory(null);
        setPhase('result');
        detectMilestone(res.result);
      } else {
        setCategory(res.nextQuestion.category);
        setPhase('chat');
      }
    } catch (error: any) {
      const status = error?.response?.status;
      const retry = () => { const d = { ...next }; delete d[lastField.key]; setDraft(d); setPhase('chat'); };
      if (error instanceof CarbonApiNotReadyError) {
        showCarbonError("Couldn't save your answer", error);
        retry();
      } else if (status === 404) {
        showAlert('Assessment ended', 'That assessment is no longer open. Please start again.');
        resetToIntro();
      } else if (status === 429) {
        showAlert('One moment', "You're going a bit fast — wait a few seconds and answer again.");
        retry();
      } else {
        showCarbonError("Couldn't save your answer", error);
        if (status === 400) await resync().catch(retry);
        else retry();
      }
    } finally {
      busyRef.current = false;
    }
  };

  // Celebrate real progress, from the backend's own data: a reached goal first,
  // then a lower footprint than last time, then a very first result.
  const detectMilestone = (r: CarbonResult) => {
    Promise.all([carbonService.getLatestResult(), carbonService.getGoal()]).then(([latest, goal]) => {
      if (latest?.result?._id && latest.result._id !== r._id) return; // not this result
      if (latest?.comparison && latest.comparison.deltaKgCO2ePerMonth < 0) setReducedKg(-latest.comparison.deltaKgCO2ePerMonth);
      if (goal?.progress.achieved && goal.progress.currentKgCO2ePerMonth === r.totalKgCO2ePerMonth) {
        setMilestone({ emoji: '🏆', title: 'Goal reached!', body: `You're under your target of ${formatKg(goal.goal.targetKgCO2ePerMonth)} kg a month.` });
      } else if (latest?.comparison?.improved && latest.comparison.deltaKgCO2ePerMonth < 0) {
        setMilestone({ emoji: '🌱', title: `You cut ${formatKg(Math.abs(latest.comparison.deltaKgCO2ePerMonth))} kg!`, body: 'Lower than last time. Keep it up!' });
      } else if (latest && !latest.comparison) {
        setMilestone({ emoji: '🎉', title: 'Your first footprint!', body: 'Now you know where you stand. Check in next month to see your progress.' });
      }
    }).catch(() => {});
  };

  const [shareOpen, setShareOpen] = useState(false);
  const share = () => setShareOpen(true);

  const answerField = (f: Field, value: FieldValue, label: string) => {
    if (!category || busyRef.current) return;
    clearComposer();
    setUndone(null);
    // A changed answer in the topic being answered gets "✓ Updated", like a changed answer
    // in a finished topic (KAR-786). Picking the same answer again changes nothing.
    const changedHere = !!undone && undone.fieldKey === f.key;
    const updated = changedHere && (value !== undone!.value || !!undone!.updated);
    let next: Draft = { ...draft, [f.key]: updated ? { value, label, updated: true } : { value, label } };
    // A new answer to a changed question keeps the later answers that still apply,
    // so they aren't asked again (KAR-701): changing short flights keeps long flights.
    // A later question the new answer makes moot (e.g. distance after "Walk or cycle")
    // is dropped as usual.
    if (undone && undone.fieldKey === f.key) {
      const stillAsked = new Set(fieldsToAsk(category, { ...next, ...undone.rest }).map((x) => x.key));
      next = { ...next, ...Object.fromEntries(Object.entries(undone.rest).filter(([k]) => stillAsked.has(k))) };
    }
    setDraft(next);
    if (!buildAnswer(category, next)) return;
    // The last topic finishes the assessment, so it waits for "See my footprint":
    // the user can check and change any answer first (KAR-633).
    if (category === CARBON_CATEGORY_ORDER[TOTAL - 1]) return;
    send(category, next, f);
  };

  // A tapped option. "6 or more" on a question with an exact follow-up doesn't answer yet:
  // Earth Buddy asks for the exact number and the text box takes it (KAR-863). Tapping any
  // other option answers as usual, which also hides that follow-up.
  const pickOption = (f: Field, o: QOption) => {
    if (f.exact && typeof o.value === 'number' && o.value >= f.exact.min) {
      if (!category || busyRef.current) return;
      clearComposer();
      setExactFor(f.key);
      setTimeout(() => inputRef.current?.focus(), 50);
      return;
    }
    answerField(f, o.value, o.label);
  };

  // The result opens at its top, once: the footprint is the first thing seen, and
  // Share and Done are a scroll away. Later layout changes don't move it (KAR-1081).
  const onResultLayout = (y: number) => {
    if (resultShownRef.current) return;
    resultShownRef.current = true;
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true }));
  };
  useEffect(() => {
    if (phase !== 'result') resultShownRef.current = false;
  }, [phase]);

  // "See my footprint": send the last topic, which returns the result.
  const finish = () => {
    if (!category || busyRef.current || !buildAnswer(category, draft)) return;
    const last = toAsk[toAsk.length - 1];
    if (last) send(category, draft, last);
  };

  // Typed (or spoken) answer. A number field takes the number it can read; an answer
  // that doesn't fit the question (wrong unit, per week instead of per day, several
  // numbers, words that belong to another question) gets a clear message instead.
  // Otherwise Earth Buddy suggests the matching options and the user taps one to confirm.
  const sendText = () => {
    if (!current) return;
    const text = input.trim();
    // The exact number after "6 or more" (KAR-863): a whole number from the option's
    // minimum up to the question's limit, never empty.
    if (exactFor === current.key && current.exact) {
      const unit = current.number?.unit || 'flights';
      if (!text) { setInputError(`Please enter the number of ${unit}.`); return; }
      refocusRef.current = true;
      const read = readNumber(current, text);
      if (read.kind === 'error') { setInputError(read.message); return; }
      if (read.kind !== 'value' || !Number.isInteger(read.value)) { setInputError(`Please enter a whole number of ${unit}, for example 8.`); return; }
      if (read.value < current.exact.min) { setInputError(`Please enter ${current.exact.min} or more, or tap another option above.`); return; }
      answerField(current, read.value, `${read.value} ${unit}`);
      return;
    }
    if (!text) return;
    refocusRef.current = true;
    // A reply to "Did you mean…?": yes picks the only suggestion, no dismisses them,
    // and naming one of the suggestions picks it. Anything else is a fresh answer.
    if (suggest && suggest.fieldKey === current.key && suggest.options.length > 0) {
      const reply = yesOrNo(text);
      if (reply === 'yes' && suggest.options.length === 1) { answerField(current, suggest.options[0].value, suggest.options[0].label); return; }
      if (reply === 'yes') { setSuggest({ ...suggest, text, prompt: 'Which one? Tap it, or say its name.' }); setInput(''); return; }
      if (reply === 'no') { setSuggest({ fieldKey: current.key, text, options: [], message: 'No problem. Please tap the right option above.' }); setInput(''); return; }
      const named = matchOptions({ ...current, options: suggest.options }, text);
      if (named.length === 1) { answerField(current, named[0].value, named[0].label); return; }
    }
    // Too short for this question (e.g. a single letter): ask for a bit more, send nothing.
    if (text.length < typingRules(current).minChars) { setInputError(tooShortMessage(current)); return; }
    if (current.number) {
      const read = readNumber(current, text);
      if (read.kind === 'value') { answerField(current, read.value, read.label); return; }
      if (read.kind === 'error') { setInputError(read.message); return; }
    }
    const options = matchOptions(current, text);
    if (options.length === 0) {
      const message = otherQuestionHint(current, text) ?? noMatchMessage(current);
      // Number questions show the message above the text box; tap questions in Earth Buddy's reply.
      if (current.number) { setInputError(message); return; }
      setSuggest({ fieldKey: current.key, text, options, message });
      setInput('');
      setInputError(null);
      return;
    }
    setSuggest({ fieldKey: current.key, text, options });
    setInput('');
    setInputError(null);
  };

  // Change an answer in the topic being answered (sent topics use startChange). Like
  // startChange, the tapped question and the ones after it are asked again.
  const changeFrom = (key: string) => {
    const at = drafted.findIndex((f) => f.key === key);
    if (at < 0) return;
    const old = draft[key];
    const drop = drafted.slice(at).map((f) => f.key);
    // The later answers are kept aside too: "Keep my old answer" brings all of them back,
    // and a new answer keeps the ones that still apply (see answerField).
    const rest: Draft = Object.fromEntries(drop.filter((k) => k !== key).map((k) => [k, draft[k]]));
    setDraft((d) => { const next = { ...d }; drop.forEach((k) => delete next[k]); return next; });
    clearComposer();
    // Remember it, so the question can offer "Keep my old answer" like a finished topic does.
    setUndone(old ? { fieldKey: key, value: old.value, label: old.label, updated: old.updated, rest } : null);
  };

  // "Keep my old answer" in the topic being answered: put back the tapped answer and
  // every answer after it, exactly as before (KAR-701). Then carry on as if they had
  // just been given: the topic is sent if it's complete, or, for the last topic, the
  // "See my footprint" step shows again.
  const keepOldAnswers = () => {
    if (!undone || !category || busyRef.current) return;
    const next: Draft = { ...draft, [undone.fieldKey]: { value: undone.value, label: undone.label, updated: undone.updated }, ...undone.rest };
    clearComposer();
    setUndone(null);
    setDraft(next);
    if (!buildAnswer(category, next)) return;
    if (category === CARBON_CATEGORY_ORDER[TOTAL - 1]) return;
    const fields = fieldsToAsk(category, next);
    const last = fields[fields.length - 1];
    if (last) send(category, next, last);
  };

  // Answer a topic that was already sent again (before the last topic, which finishes
  // the assessment). It starts at the tapped question: the answers before it in that
  // topic are kept, that question and the ones after it are asked again, right where
  // they are in the chat. The backend replaces the old answer; then the chat carries on.
  const startChange = (cat: CarbonCategoryKey, fromKey?: string) => {
    if (!category || busyRef.current || phase !== 'chat') return;
    clearComposer();
    const mine = log.filter((e) => e.field.category === cat);
    const stop = fromKey ? mine.findIndex((e) => e.field.key === fromKey) : 0;
    const keep = stop > 0 ? mine.slice(0, stop) : [];
    setEditing((e) => ({ category: cat, resumeAt: e?.resumeAt ?? category, resumeDraft: e?.resumeDraft ?? draft }));
    setJustChanged(null);
    setUndone(null);
    setCategory(cat);
    setDraft(Object.fromEntries(keep.map((e) => [e.field.key, { value: e.value, label: e.label }])));
  };

  const cancelChange = () => {
    if (!editing || busyRef.current) return;
    clearComposer();
    setCategory(editing.resumeAt);
    setDraft(editing.resumeDraft);
    setUndone(null);
    setEditing(null);
  };

  const toggleVoice = () => {
    if (listening) { recRef.current?.stop(); return; }
    try {
      const rec = new SpeechRecognition();
      rec.lang = 'en-IN';
      rec.interimResults = true;
      rec.onresult = (e: any) => { setInputError(null); setInput(Array.from(e.results).map((r: any) => r[0].transcript).join('')); };
      rec.onerror = () => showAlert("Couldn't hear you", 'Check that the microphone is allowed for this site, then try again.');
      rec.onend = () => setListening(false);
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
      showAlert("Couldn't start the mic", 'Please type your answer instead.');
    }
  };

  const inProgress = phase === 'chat' || phase === 'sending';
  // Options matching what is being typed, shown above the text box (KAR-624). Hidden
  // while Earth Buddy is already asking "Did you mean…?" about a sent answer.
  const asking = !!suggest && !!current && suggest.fieldKey === current.key && suggest.options.length > 0;
  const askingExact = !!current && exactFor === current.key && !!current.exact;
  const live = current && input.trim() && !asking && !askingExact ? prefixOptions(current, input) : [];
  // The text box is hidden while an answer is saved and comes back for the next
  // question; after a typed answer, put the cursor back in it.
  useEffect(() => {
    if (!refocusRef.current || phase !== 'chat' || !current) return;
    refocusRef.current = false;
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, [phase, current?.key, category]);
  // Every question in the last topic is answered and waiting for "See my footprint".
  const readyToFinish = phase === 'chat' && !editing && lastIsFinal && !!category && !!buildAnswer(category, draft);
  // Topics that are finished right now. A sent topic that is being changed isn't
  // finished any more: it loses its tick and shows as the current topic until the
  // new answer is sent, or the old one is kept (KAR-622).
  const done = editing ? answered.filter((c) => c !== editing.category) : answered;
  const fieldShare = toAsk.length ? drafted.length / toAsk.length : 0;
  const progressPct = phase === 'result' ? 100 : inProgress ? ((done.length + fieldShare) / TOTAL) * 100 : 0;
  // The last topic isn't sent until "See my footprint", but once all its questions are
  // answered it is complete: show its tick too (KAR-702). Changing one of its answers
  // removes the tick again until it's answered.
  const lastTopicAnswered = inProgress && !editing && lastIsFinal && !!category && !!buildAnswer(category, draft);
  const ticked = lastTopicAnswered && category ? [...done, category] : done;
  const stepNo = Math.min(answered.length + 1, TOTAL);
  const top = result?.breakdown
    ? CARBON_CATEGORY_ORDER.reduce<{ key: CarbonCategoryKey; kg: number } | null>((best, key) => {
        const kg = result.breakdown?.[key];
        return typeof kg === 'number' && kg > (best?.kg ?? 0) ? { key, kg } : best;
      }, null)
    : null;
  const shownResult = useCountUp(result?.totalKgCO2ePerMonth ?? 0);
  // Clearer results: what the band means, the top 3 sources, and a tap-to-explain CO₂e.
  const meaning = bandMeaning(result?.category, top ? CARBON_CATEGORIES[top.key].label.toLowerCase() : undefined);
  const sources = topSources(result?.breakdown, result?.totalKgCO2ePerMonth ?? 0);
  const [showCo2e, setShowCo2e] = useState(false);

  // Transcript: one section label whenever the category changes.
  let lastCategory: CarbonCategoryKey | null = null;
  const sectionFor = (cat: CarbonCategoryKey) => {
    const show = cat !== lastCategory;
    lastCategory = cat;
    return show ? <SectionLabel category={cat} /> : null;
  };

  const renderDrafted = () => (
    inProgress && drafted.map((f, i) => (
            <React.Fragment key={`${f.category}.${f.key}`}>
              {sectionFor(f.category)}
              <BotBubble><Text style={styles.botText}>{f.ask(ctx, draft)}</Text></BotBubble>
              <View style={styles.userRow}>
                <View style={styles.userBubble}><Text style={styles.userText}>{draft[f.key].label}</Text></View>
                {(draft[f.key].updated || phase === 'chat') && (
                  <View style={styles.answerMeta}>
                    {draft[f.key].updated && <Text style={styles.updatedText}>✓ Updated</Text>}
                    {phase === 'chat' && (
                      <TouchableOpacity onPress={() => changeFrom(f.key)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Change this answer" style={styles.changeBtn}>
                        <Text style={styles.changeText}>Change</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>
            </React.Fragment>
          ))
  );
  const renderCurrent = () => (
    current && (
            <>
              {sectionFor(current.category)}
              {/* Same look as changing a finished topic: a short message, then "Keep my old answer" (KAR-628). */}
              {undone && undone.fieldKey === current.key && phase === 'chat' && (
                <>
                  <BotBubble>
                    <Text style={styles.botText}>Let's change this answer. Your other answers stay as they are.</Text>
                  </BotBubble>
                  <View style={styles.chips}>
                    <TouchableOpacity style={styles.chip} onPress={keepOldAnswers} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`Keep my old answer: ${undone.label}`}>
                      <Text style={styles.chipText}>Keep my old answer</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
              <BotBubble live>
                <Text style={styles.botText}>{current.ask(ctx, draft)}</Text>
                {current.hint && <Text style={styles.botFine}>{current.hint}</Text>}
              </BotBubble>
              <View style={styles.chips}>
                {current.options.map((o) => (
                  <TouchableOpacity
                    key={String(o.value)}
                    style={[styles.chip, exactFor === current.key && current.exact && typeof o.value === 'number' && o.value >= current.exact.min ? styles.chipPrimary : null]}
                    onPress={() => pickOption(current, o)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.chipText, exactFor === current.key && current.exact && typeof o.value === 'number' && o.value >= current.exact.min ? styles.chipTextPrimary : null]}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {/* "6 or more" tapped: ask for the exact number, typed in the box below (KAR-863). */}
              {exactFor === current.key && current.exact && (
                <BotBubble live>
                  <Text style={styles.botText}>{current.exact.ask}</Text>
                  <Text style={styles.botFine}>Type the number below, for example 8. Or tap another option above.</Text>
                </BotBubble>
              )}
              {suggest && suggest.fieldKey === current.key && (
                <>
                  <View style={styles.userRow}>
                    <View style={[styles.userBubble, styles.userBubbleTyped]}><Text style={styles.userText}>{suggest.text}</Text></View>
                  </View>
                  <BotBubble live>
                    <Text style={styles.botText}>
                      {suggest.prompt ?? (suggest.options.length ? (suggest.options.length === 1 ? 'Did you mean this? You can say yes or no.' : 'Did you mean one of these?') : suggest.message) ?? "Sorry, I didn't catch that. Please tap one of the options above."}
                    </Text>
                  </BotBubble>
                  {suggest.options.length > 0 && (
                    <View style={styles.chips}>
                      {suggest.options.map((o) => (
                        <TouchableOpacity
                          key={`s-${String(o.value)}`}
                          style={[styles.chip, styles.chipPrimary]}
                          onPress={() => pickOption(current, o)}
                          activeOpacity={0.8}
                          accessibilityRole="button"
                          accessibilityLabel={`Yes, ${o.label}`}
                        >
                          <Text style={[styles.chipText, styles.chipTextPrimary]}>✓ {o.label}</Text>
                        </TouchableOpacity>
                      ))}
                      <TouchableOpacity style={styles.chip} onPress={() => setSuggest(null)} activeOpacity={0.8} accessibilityRole="button">
                        <Text style={styles.chipText}>None of these</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </>
              )}
            </>
          )
  );

  // The topic being changed: shown in place of its old answers (or at the end, for a
  // topic answered on an earlier visit), with a way to keep the old answer.
  const editInPlace = !!editing && log.some((e) => e.field.category === editing.category);
  const renderEdit = () => editing && (
    <>
      {sectionFor(editing.category)}
      <BotBubble>
        <Text style={styles.botText}>Let's change your {CARBON_CATEGORIES[editing.category].label.toLowerCase()} answer. Your other answers stay as they are.</Text>
      </BotBubble>
      {phase === 'chat' && (
        <View style={styles.chips}>
          <TouchableOpacity style={styles.chip} onPress={cancelChange} activeOpacity={0.8} accessibilityRole="button">
            <Text style={styles.chipText}>Keep my old answer</Text>
          </TouchableOpacity>
        </View>
      )}
      {renderDrafted()}
      {renderCurrent()}
    </>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="light-content" backgroundColor="#064e3b" />
      <LinearGradient colors={['#064e3b', '#166534']} style={styles.headerBg}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.closeBtn} onPress={close} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel="Close assessment">
            <X size={22} color="white" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Carbon footprint</Text>
          <Text style={styles.headerCount}>{inProgress ? `${stepNo} of ${TOTAL}` : ''}</Text>
        </View>
        {/* One icon per topic: done (tick), current (highlighted), still to come */}
        <TopicStepper answered={phase === 'result' ? CARBON_CATEGORY_ORDER : ticked} current={inProgress && !lastTopicAnswered ? category : null} />
      </LinearGradient>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={[styles.thread, !current && androidBar > 0 ? { paddingBottom: 24 + androidBar } : null]}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            // Once the result is showing, the chat never jumps to the end on its own:
            // opening "What is CO₂e?" or the confetti changes the size too (KAR-1081).
            if (phase === 'result') return;
            if (!editInPlace) scrollRef.current?.scrollToEnd({ animated: true });
          }}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hello}>
            <EarthBuddy size={120} wave cheer />
            <Text style={styles.helloName}>I'm Earth Buddy</Text>
            <Text style={styles.helloSub}>Your guide to a lighter footprint</Text>
          </View>
          <BotBubble live={phase === 'intro' || phase === 'loading'}>
            <Text style={styles.botText}>
              Hi{ctx.firstName ? ` ${ctx.firstName}` : ''}! Let's work out your carbon footprint{ctx.city ? ` in ${ctx.city}` : ''}.
            </Text>
          </BotBubble>
          <BotBubble>
            <Text style={styles.botText}>
              I'll ask about travel, home energy, food, waste, water and flights — about 2 minutes. Tap an answer, or type or say it. Your answers are saved as you go.
            </Text>
            <Text style={styles.botFine}>Your footprint is worked out with fixed formulas and standard emission factors, in kg CO₂e (one number for all the gases that heat up the Earth).</Text>
          </BotBubble>

          {phase === 'loading' && <ActivityIndicator size="small" color={colors.primary} accessibilityLabel="Loading" />}

          {(phase === 'intro' || phase === 'starting') && (
            <>
              {resumable && (
                <BotBubble live>
                  <Text style={styles.botText}>
                    Welcome back! You've already answered {listLabels(resumable.answeredCategories)}. Carry on where you left off?
                  </Text>
                </BotBubble>
              )}
              {phase === 'starting' ? (
                <ActivityIndicator size="small" color={colors.primary} accessibilityLabel="Starting" />
              ) : (
                <View style={styles.chips}>
                  <TouchableOpacity style={[styles.chip, styles.chipPrimary]} onPress={() => begin(false)} activeOpacity={0.8} accessibilityRole="button">
                    <Text style={[styles.chipText, styles.chipTextPrimary]}>{resumable ? 'Carry on' : "Let's start"}</Text>
                  </TouchableOpacity>
                  {resumable && (
                    <TouchableOpacity style={styles.chip} onPress={() => begin(true)} activeOpacity={0.8} accessibilityRole="button">
                      <Text style={styles.chipText}>Start over</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </>
          )}

          {resumedFrom.length > 0 && phase !== 'intro' && phase !== 'starting' && (
            <>
              <BotBubble><Text style={styles.botText}>Picking up where you left off — {listLabels(resumedFrom)} done.</Text></BotBubble>
              {phase === 'chat' && !editing && (
                <View style={styles.chips}>
                  {resumedFrom.map((cat) => (
                    <TouchableOpacity key={`chg-${cat}`} style={styles.chip} onPress={() => startChange(cat)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`Change your ${CARBON_CATEGORIES[cat].label.toLowerCase()} answer`}>
                      <Text style={styles.chipText}>Change {CARBON_CATEGORIES[cat].label.toLowerCase()}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </>
          )}

          {log.map(({ field, label, updated }, i) => {
            if (editInPlace && field.category === editing?.category) {
              // The topic being changed is asked again here, once, instead of its old answers.
              return log.findIndex((e) => e.field.category === field.category) === i
                ? <React.Fragment key={`edit-${field.category}`}>{renderEdit()}</React.Fragment>
                : null;
            }
            return (
              <React.Fragment key={`${field.category}.${field.key}.${i}`}>
                {sectionFor(field.category)}
                <BotBubble><Text style={styles.botText}>{field.ask(ctx, {})}</Text></BotBubble>
                <View style={styles.userRow}>
                  <View style={styles.userBubble}><Text style={styles.userText}>{label}</Text></View>
                  {(updated || (phase === 'chat' && !editing)) && (
                    <View style={styles.answerMeta}>
                      {updated && <Text style={styles.updatedText}>✓ Updated</Text>}
                      {phase === 'chat' && !editing && (
                        <TouchableOpacity onPress={() => startChange(field.category, field.key)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`Change this answer: ${label}`} style={styles.changeBtn}>
                          <Text style={styles.changeText}>Change</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </View>
              </React.Fragment>
            );
          })}

          {editing && !editInPlace && renderEdit()}

          {!editing && justChanged && inProgress && (
            <BotBubble>
              <Text style={styles.botText}>Done, I've updated your {CARBON_CATEGORIES[justChanged].label.toLowerCase()} answer. Now, back to where we were.</Text>
            </BotBubble>
          )}

          {!editing && renderDrafted()}
          {!editing && renderCurrent()}

          {/* All answered: review, then create the report (KAR-633). */}
          {readyToFinish && (
            <>
              <BotBubble live>
                <Text style={styles.botText}>That's everything! Check your answers above and tap Change on any of them if you need to. When you're happy, tap below to see your footprint.</Text>
              </BotBubble>
              <TouchableOpacity style={[styles.primaryBtn, { alignSelf: 'stretch' }]} onPress={finish} activeOpacity={0.8} accessibilityRole="button">
                <Text style={styles.primaryBtnText}>See my footprint</Text>
              </TouchableOpacity>
            </>
          )}




          {phase === 'sending' && (
            <BotBubble live>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessibilityLabel={lastIsFinal ? 'Calculating' : 'Saving'}>
                <TypingDots color={colors.primary} />
                <Text style={styles.botText}>{lastIsFinal ? 'Crunching your numbers…' : 'Got it!'}</Text>
              </View>
            </BotBubble>
          )}

          {phase === 'result' && result && (
            <View onLayout={(e) => onResultLayout(e.nativeEvent.layout.y)}>
              <BotBubble live><Text style={styles.botText}>That's everything! Here's your carbon footprint.</Text></BotBubble>
              <View style={styles.resultCard} onLayout={(e) => setCardBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
                {milestone && cardBox && <Confetti width={cardBox.width} height={cardBox.height} />}
                {milestone && (
                  <View style={styles.milestone} accessibilityLiveRegion="polite">
                    <Text style={styles.milestoneTitle}>{milestone.emoji} {milestone.title}</Text>
                    <Text style={styles.milestoneBody}>{milestone.body}</Text>
                  </View>
                )}
                <EarthBuddy size={112} wave cheer />
                <DecimalText style={styles.resultValue}>{formatKg(Math.round(shownResult * 10) / 10)}</DecimalText>
                <Text style={styles.resultUnit}>kg CO₂e / month</Text>
                <DrivingComparison totalKgPerMonth={result.totalKgCO2ePerMonth} />
                {/* Low / Medium / High scale with a marker at this result (KAR-860); it shows the band, so the band text isn't repeated */}
                <FootprintScale kgPerMonth={result.totalKgCO2ePerMonth} category={result.category} layout="boxed" />
                {meaning && <Text style={styles.resultBody}>{meaning}</Text>}
                {sources.length > 0 && (
                  <View style={styles.sources} accessible accessibilityLabel={`Where it comes from: ${sources.map((s) => `${s.label} ${s.pct} percent`).join(', ')}`}>
                    <Text style={styles.sourcesTitle}>Where it comes from</Text>
                    <View style={styles.sourceChips}>
                      {sources.map((s) => (
                        <View key={s.key} style={styles.sourceChip}>
                          <View style={[styles.sourceDot, { backgroundColor: CARBON_CATEGORIES[s.key].color }]} />
                          <Text style={styles.sourceText}>{s.label} {s.pct}%</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                )}
                {!!result.tips?.length && (
                  <View style={styles.tipsBox}>
                    <Text style={styles.sourcesTitle}>{result.tips.length > 1 ? 'Ways to bring it down' : 'A way to bring it down'}</Text>
                    {result.tips.slice(0, 3).map((t, i) => (
                      <View key={i} style={styles.tipRow}>
                        <Text style={styles.tipBullet}>{i + 1}</Text>
                        <Text style={styles.tipText}>{t}</Text>
                      </View>
                    ))}
                  </View>
                )}
                <TouchableOpacity onPress={() => setShowCo2e((v) => !v)} activeOpacity={0.8} accessibilityRole="button" accessibilityState={{ expanded: showCo2e }} style={{ marginTop: 10 }}>
                  <Text style={styles.linkFine}>{showCo2e ? 'Hide' : 'What is CO₂e?'}</Text>
                </TouchableOpacity>
                {showCo2e && <Text style={styles.fine}>{CO2E_EXPLAINED}</Text>}
                <Text style={styles.fine}>
                  Calculated {formatAssessed(result)}{result.emissionFactorVersion ? ` · emission factors ${formatPeriod(result.emissionFactorVersion) ? `as of ${formatPeriod(result.emissionFactorVersion)}` : result.emissionFactorVersion}` : ''}
                </Text>
                <TouchableOpacity style={[styles.primaryBtn, { alignSelf: 'stretch' }]} onPress={() => navigation.replace('CarbonJourney')} activeOpacity={0.8} accessibilityRole="button">
                  <Text style={styles.primaryBtnText}>View my journey</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.ghostBtn, styles.shareBtn, { alignSelf: 'stretch' }]} onPress={share} activeOpacity={0.8} accessibilityRole="button">
                  <Share2 size={16} color={colors.primary} />
                  <Text style={styles.ghostBtnText}>Share my result</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.ghostBtn, { alignSelf: 'stretch' }]} onPress={close} activeOpacity={0.8} accessibilityRole="button">
                  <Text style={styles.ghostBtnText}>Done</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </ScrollView>

        {/* Composer — type or speak: a number, or your own words for Earth Buddy to match */}
        {current && (
          <View style={[styles.composer, androidBar > 0 ? { paddingBottom: 12 + androidBar } : null]}>
            {(inputError || listening) && (
              <Text style={[styles.voiceHint, inputError ? { color: colors.danger } : null]} accessibilityLiveRegion="polite">
                {inputError ?? 'Listening… tap the mic again to stop.'}
              </Text>
            )}
            {live.length > 0 && (
              <View style={styles.liveRow} accessibilityLabel="Suggestions">
                <Text style={styles.liveLabel}>Did you mean:</Text>
                {live.map((o) => (
                  <TouchableOpacity
                    key={`live-${String(o.value)}`}
                    style={[styles.chip, styles.liveChip]}
                    onPress={() => { refocusRef.current = true; pickOption(current, o); }}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={`Answer ${o.label}`}
                  >
                    <Text style={styles.chipText}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            <View style={styles.composerRow}>
              <TextInput
                ref={inputRef}
                // Keep the cursor in the box after Enter (web drops it by default).
                blurOnSubmit={false}
                style={styles.input}
                placeholder={askingExact ? current.exact!.placeholder : current.number ? `Or type a number (${current.number.unit})…` : 'Or type in your own words…'}
                placeholderTextColor={colors.textFaint}
                value={input}
                onChangeText={(t) => { setInput(t); setInputError(null); }}
                onSubmitEditing={sendText}
                returnKeyType="send"
                keyboardType={current.number && Platform.OS !== 'web' ? (askingExact ? 'number-pad' : 'decimal-pad') : 'default'}
                maxLength={typingRules(current).maxChars}
                accessibilityLabel={`Your answer to: ${current.ask(ctx, draft)}`}
              />
              {SpeechRecognition && (
                <TouchableOpacity
                  style={[styles.roundBtn, listening && styles.roundBtnLive]}
                  onPress={toggleVoice}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={listening ? 'Stop listening' : 'Speak your answer'}
                >
                  <Mic size={18} color={listening ? 'white' : colors.primary} />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.roundBtn, styles.sendBtn, !input.trim() && styles.sendBtnOff]}
                onPress={sendText}
                disabled={!input.trim() && !askingExact}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Send answer"
              >
                <Send size={16} color="white" />
              </TouchableOpacity>
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
      <ShareSheet result={result} visible={shareOpen} onClose={() => setShareOpen(false)} reducedKg={reducedKg} />
    </SafeAreaView>
  );
}

// Widest the chat gets on a big screen (KAR-649): wide enough for Earth Buddy's messages
// to read comfortably on desktop, not edge to edge. Phones and tablets use their full width.
const CHAT_WIDTH = 960;

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.bg },
  headerBg: { borderBottomLeftRadius: 24, borderBottomRightRadius: 24, paddingBottom: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12, maxWidth: CHAT_WIDTH, width: '100%', alignSelf: 'center' },
  headerTitle: { fontSize: 17, fontWeight: '800', color: 'white' },
  headerCount: { width: 56, textAlign: 'right', fontSize: 12, fontWeight: '700', color: 'rgba(255,255,255,0.8)' },
  closeBtn: { width: 42, height: 42, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.25)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.15)' },

  thread: { padding: 16, paddingBottom: 24, gap: 10, maxWidth: CHAT_WIDTH, width: '100%', alignSelf: 'center' },
  botRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, maxWidth: '90%' },
  hello: { alignItems: 'center', paddingTop: 4, paddingBottom: 6, gap: 2 },
  helloName: { fontSize: 18, fontWeight: '900', color: c.text, marginTop: 6 },
  helloSub: { fontSize: 13, fontWeight: '600', color: c.textMuted },
  botBubble: { flexShrink: 1, backgroundColor: c.surface, borderRadius: 16, borderBottomLeftRadius: 4, paddingVertical: 10, paddingHorizontal: 14, borderWidth: 1, borderColor: c.border, elevation: 2, shadowColor: c.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.05, shadowRadius: 8 },
  botText: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: c.text },
  botFine: { fontSize: 11.5, lineHeight: 16, fontWeight: '500', color: c.textMuted, marginTop: 6 },
  userRow: { alignItems: 'flex-end', gap: 2 },
  userBubble: { maxWidth: '80%', backgroundColor: '#16a34a', borderRadius: 16, borderBottomRightRadius: 4, paddingVertical: 10, paddingHorizontal: 14 },
  userText: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: 'white' },
  changeBtn: { paddingVertical: 4, paddingHorizontal: 6 },
  answerMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  updatedText: { fontSize: 12, fontWeight: '700', color: c.textMuted },
  changeText: { fontSize: 12, fontWeight: '700', color: c.primary },

  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', marginTop: 10 },
  sectionTile: { width: 22, height: 22, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  sectionText: { fontSize: 11, fontWeight: '900', letterSpacing: 0.8, textTransform: 'uppercase' },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 36 },
  chip: { borderWidth: 1.5, borderColor: '#86efac', backgroundColor: c.surface, borderRadius: 100, paddingVertical: 10, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '800', color: c.primary },
  chipPrimary: { backgroundColor: '#16a34a', borderColor: '#16a34a' },
  chipTextPrimary: { color: 'white' },

  primaryBtn: { marginTop: 8, backgroundColor: '#16a34a', borderRadius: 12, paddingVertical: 15, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: 'white', fontSize: 15, fontWeight: '800' },
  ghostBtn: { marginTop: 10, borderWidth: 1, borderColor: c.borderStrong, borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  ghostBtnText: { color: c.primary, fontSize: 14.5, fontWeight: '800' },

  userBubbleTyped: { backgroundColor: '#4ade80' },
  milestone: { alignSelf: 'stretch', alignItems: 'center', backgroundColor: c.primarySoft, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 6 },
  milestoneTitle: { fontSize: 18, fontWeight: '900', color: c.primary, textAlign: 'center' },
  milestoneBody: { fontSize: 13, fontWeight: '600', color: c.textMuted, textAlign: 'center', marginTop: 3, lineHeight: 18 },
  shareBtn: { flexDirection: 'row', justifyContent: 'center', gap: 8 },
  resultCard: { backgroundColor: c.surface, borderRadius: 24, padding: 20, alignItems: 'center', elevation: 8, shadowColor: c.shadow, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 16 },
  resultValue: { fontSize: 44, fontWeight: '900', color: c.text, letterSpacing: -1 },
  resultUnit: { fontSize: 13, fontWeight: '600', color: c.textMuted },
  resultBody: { fontSize: 14, color: c.textMuted, lineHeight: 21, textAlign: 'center', marginTop: 10 },
  tipsBox: { alignSelf: 'stretch', marginTop: 14, alignItems: 'center' },
  tipRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, alignSelf: 'stretch', marginTop: 8, padding: 10, borderRadius: 12, backgroundColor: c.surfaceAlt },
  tipBullet: { width: 22, height: 22, borderRadius: 11, overflow: 'hidden', textAlign: 'center', lineHeight: 22, fontSize: 12, fontWeight: '900', color: 'white', backgroundColor: c === lightColors ? '#15803d' : '#16a34a' },
  tipText: { flex: 1, fontSize: 13, lineHeight: 19, color: c.text, fontWeight: '600' },
  fine: { fontSize: 12, color: c.textMuted, marginTop: 10, textAlign: 'center' },
  linkFine: { fontSize: 12, fontWeight: '700', color: c === lightColors ? '#15803d' : '#4ade80', textAlign: 'center', textDecorationLine: 'underline' },
  sources: { alignSelf: 'stretch', marginTop: 12, alignItems: 'center' },
  sourcesTitle: { fontSize: 12, fontWeight: '800', color: c.textMuted, letterSpacing: 0.3, marginBottom: 6 },
  sourceChips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 6 },
  sourceChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 100, backgroundColor: c.surfaceAlt },
  sourceDot: { width: 8, height: 8, borderRadius: 4 },
  sourceText: { fontSize: 12, fontWeight: '700', color: c.text },

  composer: { backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 12, paddingTop: 10, paddingBottom: Platform.OS === 'ios' ? 28 : 12 },
  composerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: CHAT_WIDTH, width: '100%', alignSelf: 'center' },
  input: { flex: 1, minHeight: 44, borderRadius: 100, backgroundColor: c.inputBg, borderWidth: 1, borderColor: c.border, paddingHorizontal: 16, fontSize: 14, color: c.text },
  roundBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#86efac', backgroundColor: c.surface },
  roundBtnLive: { backgroundColor: '#e11d48', borderColor: '#e11d48' },
  sendBtn: { backgroundColor: '#16a34a', borderColor: '#16a34a' },
  sendBtnOff: { backgroundColor: '#9cccb0', borderColor: '#9cccb0' },
  liveRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, maxWidth: CHAT_WIDTH, width: '100%', alignSelf: 'center', marginBottom: 8 },
  liveLabel: { fontSize: 12, fontWeight: '700', color: c.textMuted },
  liveChip: { minHeight: 34, paddingVertical: 6, paddingHorizontal: 12 },
  voiceHint: { fontSize: 12, fontWeight: '600', color: c.textMuted, textAlign: 'center', marginBottom: 8 },
}));
