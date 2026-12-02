
const path = require('path');
const webpack = require('webpack');
const TerserPlugin = require("terser-webpack-plugin")

// TODO: use env variable to share between bash script and the config. Or bash script even necessary?
const cinnamonVersion = '3.8'
const appletName = __dirname.split('/').slice(-1)[0]

/** @type {import('webpack').Configuration} */
module.exports = {
    mode: 'production',
    entry: {
        applet: {
            import: './src/3_8/bootstrap.ts',
            library: { name: 'main', type: 'var', export: 'main' },
        },
        'weather-applet': {
            import: './src/3_8/applet.ts',
            library: { name: 'weatherApplet', type: 'var' },
        },
    },
    //devtool: "eval-source-map",
    target: 'node', // without webpack renames 'global'
    optimization: {
        /*minimizer: [
            new TerserPlugin({
                parallel: true,
                extractComments: false,
                terserOptions: {
                    compress: {
                        defaults: false,
                        unused: true,
                    },
                    output: {
                        beautify: true
                    },
                    mangle: false,
                    format: {
                        comments: 'all'
                    }
                }
            })
        ],*/
        minimize: false,
        usedExports: true,
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                use: 'ts-loader',
                exclude: /node_modules/,
            },
            {	// Some imported libraries are higher than
                // es2017 (like Luxon) so we transpile them.
                // Ensures compatibility to libjs52 package (Mint 19-19.3)
                test: /\.js$/,
                include: /node_modules/,
                use: {
                    loader: "babel-loader",
                    options: {
                        presets: [
                            [
                                "@babel/env",
                                {
                                    "targets": {
                                        "firefox": "52"
                                    }
                                }
                            ]
                        ]
                    }
                }
            }
        ],
    },
    resolve: {
        extensions: ['.ts', '.js'],
    },
    output: {
        path: path.resolve(__dirname, `files/${appletName}/${cinnamonVersion}/`),
        filename: '[name].js',
    },
};
