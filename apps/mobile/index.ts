// The app's entry. A push can start the app with no screen: what opens it has to be defined before
// the router loads any, and nothing under src/app loads until a screen is drawn.
import "./src/polyfills";
import "./src/lib/push/task";
import "expo-router/entry";
