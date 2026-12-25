/**
 * Test preload: the one stand-in for the native packages, which Bun can't load. Views are host
 * element names, so a test walks into what the app's own modules render (ENG-1759).
 */
import { plugin } from "bun";
import { native } from "./native.testing.ts";

const nothing = () => undefined;

const subscription = () => ({ remove: nothing });

/** A value handed to a style or a call that tests never read. */
const inert = () => ({});

const named = (...names: ReadonlyArray<string>) =>
  Object.fromEntries(names.map((name) => [name, name]));

const timing = () => ({ start: nothing, stop: nothing, reset: nothing });

class AnimatedValue {
  setValue = nothing;
  stopAnimation = nothing;
  interpolate = inert;
}

const easing = () => (step: number) => step;

const Easing = {
  linear: (step: number) => step,
  ease: (step: number) => step,
  quad: (step: number) => step,
  cubic: (step: number) => step,
  bezier: easing,
  bezierFn: easing,
  in: easing,
  out: easing,
  inOut: easing,
};

const reactNative = {
  ...named(
    "ActivityIndicator",
    "FlatList",
    "Image",
    "KeyboardAvoidingView",
    "Pressable",
    "ScrollView",
    "SectionList",
    "Switch",
    "Text",
    "TextInput",
    "View"
  ),
  AccessibilityInfo: {
    announceForAccessibility: (text: string) => void native.announced.push(text),
    isReduceMotionEnabled: async () => false,
    addEventListener: subscription,
  },
  ActionSheetIOS: { showActionSheetWithOptions: nothing },
  Alert: { alert: nothing },
  Animated: {
    ...named("Image", "ScrollView", "Text", "View"),
    Value: AnimatedValue,
    createAnimatedComponent: <T>(component: T) => component,
    timing,
    spring: timing,
    sequence: timing,
    parallel: timing,
    delay: timing,
    loop: timing,
    event: inert,
  },
  AppState: { currentState: "active", addEventListener: subscription },
  Appearance: { setColorScheme: nothing, getColorScheme: () => null },
  Dimensions: { get: () => native.window, addEventListener: subscription },
  Easing,
  Keyboard: { dismiss: nothing, addListener: subscription },
  LayoutAnimation: { configureNext: nothing, create: inert, Presets: {} },
  Linking: {
    openURL: async () => undefined,
    getInitialURL: async () => null,
    addEventListener: subscription,
  },
  PixelRatio: { get: () => native.window.scale, roundToNearestPixel: (size: number) => size },
  Platform: { OS: "ios", select: <T>(options: { ios?: T }) => options.ios },
  Settings: { get: (key: string) => native.settings.get(key), set: nothing },
  StyleSheet: {
    create: <T>(styles: T) => styles,
    flatten: <T>(style: T) => style,
    hairlineWidth: 1,
    absoluteFill: {},
  },
  useColorScheme: () => null,
  useWindowDimensions: () => native.window,
};

const reanimated = {
  default: named("Image", "ScrollView", "Text", "View"),
  Easing,
  Extrapolation: { CLAMP: "clamp" },
  ReduceMotion: { Never: "never", System: "system" },
  interpolate: () => 0,
  useAnimatedScrollHandler: () => nothing,
  useAnimatedStyle: inert,
  useSharedValue: <T>(value: T) => ({ value }),
  withDelay: <T>(_: number, value: T) => value,
  withTiming: <T>(value: T) => value,
};

const svg = {
  default: "Svg",
  ...named(
    "Circle",
    "Defs",
    "G",
    "Image",
    "Line",
    "Mask",
    "Path",
    "RadialGradient",
    "Rect",
    "Stop"
  ),
  LinearGradient: "Gradient",
};

const newPushKey = async () => (native.pushKey = `push-key-${(native.pushKeys += 1)}`);

const polarisPush = {
  pushKey: async () => native.pushKey ?? newPushKey(),
  rotatePushKey: newPushKey,
  apnsEnvironment: () => "sandbox",
  beginAnswer: async () => undefined,
  endAnswer: async () => undefined,
};

const stubs = {
  "react-native": reactNative,
  "react-native-svg": svg,
  "react-native-reanimated": reanimated,
  "react-native-worklets": { scheduleOnRN: nothing },
  "react-native-safe-area-context": {
    ...named("SafeAreaProvider", "SafeAreaView"),
    SafeAreaInsetsContext: { Consumer: "SafeAreaInsetsConsumer" },
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  },
  "react-native-gesture-handler": named("GestureHandlerRootView"),
  "react-native-gesture-handler/ReanimatedSwipeable": { default: "Swipeable" },
  "react-native-webview": named("WebView"),
  expo: {
    requireNativeModule: (name: string) => (name === "PolarisPush" ? polarisPush : {}),
    requireOptionalNativeModule: () => null,
    requireNativeView: (name: string) => name,
  },
  "expo-audio": {
    requestRecordingPermissionsAsync: async () => ({ granted: false }),
    setAudioModeAsync: async () => undefined,
    useAudioStream: () => ({ stream: null, isStreaming: false }),
  },
  "expo-camera": {
    CameraView: "CameraView",
    useCameraPermissions: () => [null, nothing, nothing],
  },
  "expo-document-picker": {
    getDocumentAsync: async () => ({ canceled: true, assets: null }),
  },
  "expo-file-system": {
    Directory: class {},
    File: class {},
    Paths: { document: "/nowhere", cache: "/nowhere" },
  },
  "expo-glass-effect": {
    GlassView: "GlassView",
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
  },
  "expo-haptics": {
    ImpactFeedbackStyle: { Light: "light", Rigid: "rigid" },
    NotificationFeedbackType: { Success: "success", Warning: "warning" },
    impactAsync: async () => undefined,
    notificationAsync: async () => undefined,
    selectionAsync: async () => undefined,
  },
  "expo-hinge": { useHinge: () => null },
  "expo-image-picker": {
    UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" },
    launchImageLibraryAsync: async () => ({ canceled: true, assets: null }),
  },
  "expo-notifications": {
    setNotificationHandler: nothing,
    setNotificationCategoryAsync: async () => null,
    requestPermissionsAsync: async () => ({ granted: true }),
    getDevicePushTokenAsync: async () => ({ type: "ios", data: "AB".repeat(32) }),
    getLastNotificationResponseAsync: async () => null,
    addNotificationResponseReceivedListener: subscription,
    addNotificationReceivedListener: subscription,
  },
  "expo-router": {
    ...named("Redirect", "Stack", "ThemeProvider"),
    DarkTheme: { colors: {} },
    DefaultTheme: { colors: {} },
    router: { push: nothing, replace: nothing, back: nothing, navigate: nothing },
    useGlobalSearchParams: inert,
    useLocalSearchParams: inert,
    useNavigation: () => ({ addListener: () => nothing, setOptions: nothing }),
    useRootNavigationState: () => null,
    useSegments: () => [],
    useTheme: () => ({ colors: {} }),
  },
  "expo-router/native-tabs": { NativeTabs: "NativeTabs" },
  "expo-screen-orientation": {
    OrientationLock: { PORTRAIT_UP: "portrait" },
    lockAsync: async () => undefined,
    unlockAsync: async () => undefined,
  },
  "expo-secure-store": {
    getItemAsync: async () => null,
    setItemAsync: async () => undefined,
    deleteItemAsync: async () => undefined,
  },
  "expo-status-bar": named("StatusBar"),
  "expo-symbols": named("SymbolView"),
};

// Metro's global; a release build's value, so no development fixture turns on.
Object.assign(globalThis, { __DEV__: false });

plugin({
  name: "native-stubs",
  setup(build) {
    for (const [specifier, exports] of Object.entries(stubs))
      build.module(specifier, () => ({ exports: { ...exports }, loader: "object" }));
  },
});
