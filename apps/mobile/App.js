import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { GoogleSignin } from '@react-native-google-signin/google-signin';

// Set EXPO_PUBLIC_API_URL to an address reachable from your phone, not localhost.
const API = process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:4000';
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const tabs = ['Home', 'Chat', 'Review', 'Friends', 'Categories'];
const googleClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
if (googleClientId) GoogleSignin.configure({ webClientId: googleClientId });

export default function App() {
  const [tab, setTab] = useState('Home');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => { SecureStore.getItemAsync('sessionToken').then(setToken).finally(() => setLoadingSession(false)); }, []);
  async function signIn(path, body) {
    if (!__DEV__ && !API.startsWith('https://')) return Alert.alert('Secure connection required', 'Configure an HTTPS API URL before signing in.');
    setBusy(true);
    try {
      const response = await fetch(`${API}/auth/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.message === 'string' ? result.message : 'Unable to sign in.');
      await SecureStore.setItemAsync('sessionToken', result.token);
      setPassword('');
      setToken(result.token);
    } catch (e) { Alert.alert('Sign-in failed', e.message || 'Check your connection.'); }
    finally { setBusy(false); }
  }
  async function googleSignIn() {
    if (!googleClientId) return Alert.alert('Google sign-in unavailable', 'Configure EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID and the native Google client IDs.');
    try {
      await GoogleSignin.hasPlayServices();
      const result = await GoogleSignin.signIn();
      if (result.type === 'cancelled') return;
      if (!result.data?.idToken) throw new Error('Google did not return an ID token.');
      await signIn('google', { idToken: result.data.idToken });
    } catch (e) { Alert.alert('Google sign-in failed', e.message || 'Please try again.'); }
  }
  async function signOut() {
    try { await request('/auth/logout', { method: 'POST' }); }
    catch { Alert.alert('Sign-out', 'Could not revoke the server session. The local session will still be removed.'); }
    await SecureStore.deleteItemAsync('sessionToken');
    setToken(null); setData(null); setMessages([]); setTab('Home');
  }

  async function request(path, options) {
    const response = await fetch(`${API}${path}`, { ...options, headers: { ...options?.headers, Authorization: `Bearer ${token}` } });
    if (response.status === 401) {
      await SecureStore.deleteItemAsync('sessionToken'); setToken(null); setData(null); setMessages([]);
      throw new Error('Session expired');
    }
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return response.json();
  }
  async function refresh() {
    try {
      const [bootstrap, dashboard, review, friends] = await Promise.all(['/bootstrap', '/dashboard', '/review', '/friends'].map((path) => request(path)));
      setData({ bootstrap, dashboard, review, friends });
      setError('');
    } catch { setError(`Can't connect to the API at ${API}. Check your mobile API address and network.`); }
  }
  useEffect(() => { if (token) refresh(); }, [token]);
  async function send() {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const transaction = await request('/chat/transactions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
      setMessages((items) => [...items, { text, transaction }]);
      setMessage('');
      await refresh();
    } catch { Alert.alert('Not saved', 'Could not save the transaction. Include an amount and check your API connection.'); }
    finally { setBusy(false); }
  }
  async function approve(id) {
    try { await request(`/review/${id}/approve`, { method: 'PATCH' }); await refresh(); }
    catch { Alert.alert('Could not approve', 'Please check the API connection and try again.'); }
  }
  if (loadingSession) return <SafeAreaView style={styles.safe}><ActivityIndicator /></SafeAreaView>;
  if (!token) return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"><Text style={styles.brand}>Expense<Text style={styles.pink}>Buddy</Text></Text><Text style={styles.title}>{registering ? 'Create account' : 'Welcome back'}</Text><Text style={styles.subtitle}>Sign in to keep your expenses private.</Text>{registering && <TextInput style={styles.input} placeholder="Your name" value={name} onChangeText={setName} autoComplete="name" /> }<TextInput style={styles.input} placeholder="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" /><TextInput style={styles.input} placeholder={registering ? 'Password (12+ characters)' : 'Password'} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" /><Button title={busy ? 'Please wait…' : registering ? 'Create account' : 'Sign in'} disabled={busy} onPress={() => signIn(registering ? 'register' : 'login', { name, email, password })} /><Button title="Continue with Google" disabled={busy} onPress={googleSignIn} /><TouchableOpacity onPress={() => setRegistering(!registering)}><Text style={styles.subtitle}>{registering ? 'Already have an account? Sign in' : 'New here? Create an account'}</Text></TouchableOpacity></ScrollView></SafeAreaView>;
  return <SafeAreaView style={styles.safe}><StatusBar barStyle="dark-content" />
    <View style={styles.header}><Text style={styles.brand}>Expense<Text style={styles.pink}>Buddy</Text></Text><Text style={styles.caption}>YOUR MONEY, MADE SIMPLE</Text></View>
    <TouchableOpacity onPress={signOut} style={{ alignSelf: 'flex-end', paddingHorizontal: 20, paddingVertical: 8 }}><Text>Sign out</Text></TouchableOpacity>
    {!!error && <TouchableOpacity style={styles.error} onPress={refresh}><Text>{error} Tap to retry.</Text></TouchableOpacity>}
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>{tab === 'Home' ? `Hello, ${data?.bootstrap.user.name || 'there'} ✨` : tab}</Text>
      {tab === 'Home' && (data ? <><Text style={styles.subtitle}>Your finances at a glance</Text><View style={styles.hero}><Text style={styles.label}>TOTAL SPENDING</Text><Text style={styles.total}>{money(data.dashboard.expenses)}</Text><Text>Saved {money(data.dashboard.saved)} · Income {money(data.dashboard.income)}</Text></View><Text style={styles.section}>Recent activity</Text>{data.dashboard.recent.map((tx) => <Row key={tx.id} title={tx.description} detail={tx.category?.name || tx.type} value={money(tx.amount)} />)}</> : <ActivityIndicator />)}
      {tab === 'Chat' && <><Text style={styles.subtitle}>Describe an expense and we'll categorise it.</Text><View style={styles.bubble}><Text>Try “₹420 at Swiggy for dinner”.</Text></View>{messages.map((item, i) => <View key={i}><View style={styles.userBubble}><Text>{item.text}</Text></View><View style={styles.bubble}><Text>Saved: {money(item.transaction.amount)} · {item.transaction.category?.name || 'Uncategorised'}</Text></View></View>)}<TextInput style={styles.input} value={message} onChangeText={setMessage} placeholder="e.g. ₹350 for coffee" returnKeyType="send" onSubmitEditing={send} /><Button title={busy ? 'Saving…' : 'Save expense'} onPress={send} disabled={busy || !message.trim()} /></>}
      {tab === 'Review' && <>{data?.review.length ? data.review.map((tx) => <View key={tx.id}><Row title={tx.description} detail={tx.category?.name || 'Uncategorised'} value={money(tx.amount)} /><Button title="Approve" onPress={() => approve(tx.id)} /></View>) : <Text style={styles.subtitle}>No transactions awaiting review.</Text>}</>}
      {tab === 'Friends' && <>{data?.friends.map((friend) => <Row key={friend.id} title={friend.name} detail="Owes you" value={money(friend.owed)} />)}</>}
      {tab === 'Categories' && <>{data?.bootstrap.categories.map((category) => <Row key={category.id} title={`${category.icon || '✨'}  ${category.name}`} detail={`${category.subcategories.length} subcategories`} value={category.monthlyLimit ? money(category.monthlyLimit) : ''} />)}</>}
    </ScrollView>
    <View style={styles.nav}>{tabs.map((item) => <TouchableOpacity key={item} onPress={() => { setTab(item); refresh(); }} style={styles.navItem}><Text style={[styles.navText, tab === item && styles.active]}>{item}</Text></TouchableOpacity>)}</View>
  </SafeAreaView>;
}
function Row({ title, detail, value }) { return <View style={styles.row}><View style={styles.rowText}><Text style={styles.rowTitle}>{title}</Text><Text style={styles.caption}>{detail}</Text></View><Text style={styles.rowTitle}>{value}</Text></View>; }
function Button({ title, onPress, disabled }) { return <TouchableOpacity style={[styles.button, disabled && { opacity: 0.5 }]} disabled={disabled} onPress={onPress}><Text style={styles.buttonText}>{title}</Text></TouchableOpacity>; }
const styles = StyleSheet.create({ safe: { flex: 1, backgroundColor: '#fff9ee' }, header: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, borderBottomWidth: 2, borderColor: '#183b32' }, brand: { fontSize: 27, fontWeight: '900', color: '#183b32' }, pink: { color: '#ef5b7b' }, caption: { color: '#687a72', fontSize: 11, marginTop: 3 }, notice: { backgroundColor: '#ffe58b', padding: 9 }, noticeText: { color: '#493900', fontSize: 11, textAlign: 'center' }, error: { backgroundColor: '#ffd5d5', padding: 12 }, content: { padding: 20, paddingBottom: 40 }, title: { fontSize: 30, fontWeight: '800', color: '#183b32', marginBottom: 8 }, subtitle: { color: '#687a72', marginBottom: 16 }, hero: { padding: 22, backgroundColor: '#f794ae', borderRadius: 22, borderWidth: 2, borderColor: '#183b32', marginVertical: 12 }, label: { fontWeight: '700', fontSize: 11, color: '#183b32' }, total: { fontSize: 34, fontWeight: '900', color: '#183b32', marginVertical: 8 }, section: { color: '#183b32', fontWeight: '800', fontSize: 19, marginVertical: 14 }, row: { flexDirection: 'row', alignItems: 'center', padding: 15, backgroundColor: 'white', borderWidth: 1, borderColor: '#d9ded6', borderRadius: 15, marginBottom: 8 }, rowText: { flex: 1 }, rowTitle: { fontSize: 15, fontWeight: '700', color: '#183b32' }, bubble: { padding: 14, borderRadius: 16, backgroundColor: 'white', borderWidth: 1, borderColor: '#183b32', marginBottom: 10, alignSelf: 'flex-start' }, userBubble: { padding: 14, borderRadius: 16, backgroundColor: '#c9eed8', marginBottom: 10, alignSelf: 'flex-end' }, input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#183b32', borderRadius: 14, padding: 14, marginVertical: 12 }, button: { backgroundColor: '#183b32', padding: 13, borderRadius: 12, alignItems: 'center', marginBottom: 10 }, buttonText: { color: 'white', fontWeight: '700' }, nav: { flexDirection: 'row', borderTopWidth: 1, borderColor: '#d9ded6', backgroundColor: 'white', paddingVertical: 15 }, navItem: { flex: 1, alignItems: 'center' }, navText: { fontSize: 11, color: '#687a72' }, active: { color: '#e65377', fontWeight: '800' } });
