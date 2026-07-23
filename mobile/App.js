import { StatusBar } from 'expo-status-bar';
import { useMemo, useState } from 'react';
import {
  Platform,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Pressable,
} from 'react-native';
import { WebView } from 'react-native-webview';

// Simulator: localhost. Physical device: https ngrok base (no path).
const DEFAULT_SERVER = 'http://localhost:3080';

function normalizeBase(url) {
  return String(url || '')
    .trim()
    .replace(/\/$/, '');
}

export default function App() {
  const [serverBase, setServerBase] = useState(DEFAULT_SERVER);
  const [appliedBase, setAppliedBase] = useState(DEFAULT_SERVER);
  const [log, setLog] = useState('Waiting for Microform…');

  // Same Microform page as web; embedded=1 tweaks copy for the native shell.
  const checkoutUrl = useMemo(() => {
    const base = normalizeBase(appliedBase);
    return `${base}/microform.html?embedded=1`;
  }, [appliedBase]);

  const webviewSource = useMemo(() => {
    const headers = {};
    // Free ngrok interstitial breaks WebViews unless this header is set.
    if (/ngrok/i.test(checkoutUrl)) {
      headers['ngrok-skip-browser-warning'] = 'true';
    }
    return { uri: checkoutUrl, headers };
  }, [checkoutUrl]);

  // Messages from microform.html via ReactNativeWebView.postMessage
  function onMessage(event) {
    let data;
    try {
      data = JSON.parse(event.nativeEvent.data);
    } catch {
      setLog(String(event.nativeEvent.data));
      return;
    }

    switch (data.type) {
      case 'ready':
        setLog('Microform ready inside WebView.');
        break;
      case 'token':
        setLog(
          'Transient token received in React Native.\n' +
            String(data.transientToken || '').slice(0, 40) +
            '…'
        );
        break;
      case 'payment_ok':
        setLog(
          `Payment ${data.status || 'ok'}\n${data.paymentId || ''}`.trim()
        );
        break;
      case 'payment_error':
      case 'error':
        setLog(
          data.message ||
            (data.body && JSON.stringify(data.body).slice(0, 240)) ||
            'Error'
        );
        break;
      default:
        setLog(JSON.stringify(data));
    }
  }

  function onWebViewError(event) {
    const { description, code, url } = event.nativeEvent || {};
    setLog(
      `WebView load failed (${code ?? '?'})\n${description || 'Unknown error'}\n${url || checkoutUrl}`
    );
  }

  function onHttpError(event) {
    const { statusCode, url } = event.nativeEvent || {};
    setLog(`HTTP ${statusCode} loading\n${url || checkoutUrl}`);
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <Text style={styles.title}>Microform (Expo)</Text>
        <Text style={styles.sub}>
          On a phone, paste your https ngrok base URL (no path), then Load
          checkout.
        </Text>
        <Text style={styles.label}>Demo server base URL</Text>
        <TextInput
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          textContentType="URL"
          keyboardType="url"
          value={serverBase}
          onChangeText={setServerBase}
          placeholder="https://xxxx.ngrok-free.app"
        />
        <Pressable
          style={styles.button}
          onPress={() => {
            const base = normalizeBase(serverBase);
            setServerBase(base);
            setAppliedBase(base);
            setLog(`Loading\n${base}/microform.html?embedded=1`);
          }}
        >
          <Text style={styles.buttonText}>Load checkout</Text>
        </Pressable>
      </View>

      <View style={styles.webviewWrap}>
        <WebView
          key={checkoutUrl}
          source={webviewSource}
          onMessage={onMessage}
          onError={onWebViewError}
          onHttpError={onHttpError}
          style={styles.webview}
          originWhitelist={['*']}
          setSupportMultipleWindows={false}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          // Android cleartext to LAN http during local demos
          mixedContentMode="always"
        />
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerLabel}>Native bridge</Text>
        <Text style={styles.footerLog}>{log}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f6f7f9' },
  header: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#d8dde3',
    backgroundColor: '#fff',
  },
  title: { fontSize: 18, fontWeight: '600', color: '#1a1d21' },
  sub: { marginTop: 4, fontSize: 13, color: '#5c6570', lineHeight: 18 },
  label: {
    marginTop: 10,
    fontSize: 12,
    fontWeight: '600',
    color: '#5c6570',
  },
  input: {
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#d8dde3',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#fafbfc',
    fontSize: 14,
  },
  button: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: '#0b5fff',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  webviewWrap: {
    flex: 1,
    margin: 12,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#d8dde3',
    backgroundColor: '#fff',
  },
  webview: { flex: 1, backgroundColor: 'transparent' },
  footer: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#d8dde3',
    backgroundColor: '#fff',
    minHeight: 88,
  },
  footerLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#5c6570',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  footerLog: {
    marginTop: 4,
    fontSize: 13,
    color: '#1a1d21',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});
