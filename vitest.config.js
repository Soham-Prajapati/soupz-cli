export default {
    test: {
        fileParallelism: false,
        globalSetup: ['./tests/test-home.js'],
        setupFiles: ['./tests/fake-tools.js'],
    },
};
