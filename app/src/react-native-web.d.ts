// react-native-web ships no types. Mission renders these few parts itself; a plugin gets the whole module.
declare module "react-native-web" {
  import type { ComponentType, ReactNode } from "react";

  type Style = unknown;
  export const View: ComponentType<{ style?: Style; children?: ReactNode }>;
  export const Text: ComponentType<{ style?: Style; children?: ReactNode; selectable?: boolean }>;
  export const ScrollView: ComponentType<{
    style?: Style;
    contentContainerStyle?: Style;
    horizontal?: boolean;
    children?: ReactNode;
  }>;
  export const FlatList: unknown;

  /** A part as a plugin gets it: its style may be a function of its state (Pressable). */
  type Part = ComponentType<{ style?: Style; contentContainerStyle?: Style; children?: ReactNode }>;
  export const TextInput: Part;
  export const Pressable: Part;
  export const TouchableOpacity: Part;
  export const TouchableHighlight: Part;
  export const StyleSheet: { flatten(style: Style): Record<string, unknown> | undefined };
}
