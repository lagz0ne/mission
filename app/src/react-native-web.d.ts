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
  export const TextInput: unknown;
}
