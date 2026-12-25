# Generative UI plugin, as Paseo serves it

The client bundles of the plugin `paseo-plugin-genui` (https://github.com/anh-chu/paseo-plugin-genui), unchanged. They
are © its authors, under the Apache License 2.0; Mission's tests run each one to check that Mission's chat draws its
blocks as Paseo's app does. The servers change to a new release one after another, so Mission draws both.

Each is the npm package, built by the plugin compiler of the Paseo daemon 0.22.3 (`compileDirectoryPlugin` in
`@getpaseo/server`), which is what the daemon serves. Its hash is Paseo's `clientBundleHash`.

- `client-0.3.3.bundle.txt`: c29017e7d986c7a48d58ae955e345f503a0369f0e9e6af86b76f79cddf25822a
- `client-0.4.1.bundle.txt`: 6f09759cbbbe6042de6538d1f61eed01d106097507b712f6c244f4be0775fc27
