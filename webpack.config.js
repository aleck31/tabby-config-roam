const fs = require('fs')
const path = require('path')
const webpack = require('webpack')
const pkg = require('./package.json')

module.exports = {
  target: 'node',
  entry: './src/index.ts',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'index.js',
    libraryTarget: 'commonjs2',
    // Stale chunks from earlier builds must not end up in the published package.
    clean: true,
  },
  resolve: {
    extensions: ['.ts', '.js'],
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
    ],
  },
  plugins: [
    new webpack.BannerPlugin({
      banner: `/*!\n${fs.readFileSync(path.join(__dirname, 'src/NOTICE.txt'), 'utf8')}*/`,
      raw: true,
      entryOnly: true,
      // After minifying, which would move it to a file of its own.
      stage: webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE + 1,
    }),
    new webpack.DefinePlugin({
      PLUGIN_VERSION: JSON.stringify(pkg.version),
    }),
  ],
  externals: [
    /^@angular/,
    /^tabby-/,
    /^rxjs/,
  ],
}
