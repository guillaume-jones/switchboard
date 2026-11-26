# What voice.install downloads and voice.listen runs: transcribe.cpp (MIT) and its conversions of Whisper large-v3-turbo
# and Silero VAD (MIT), pinned by hash. Sourced by both, so a new version is picked up by changing only this file.
pypi=https://files.pythonhosted.org/packages
lib="transcribe-cpp-0.4.2"
wheel_url="$pypi/b3/fa/7bbe86d8d8ce396943615dfb649dbcc524442141241854ab7e904358cb15/transcribe_cpp-0.4.2-py3-none-any.whl"
wheel_sha=dbbdef5febf1f786730ef1bb038f732cd2264b544aa1177ff335ef061741bb2e
native_url="$pypi/74/64/2881eb2784c12cc897b37f48bbdd88e55f803c63b5498fbf0b8c9b1d1d52/transcribe_cpp_native-0.4.2-py3-none-macosx_11_0_arm64.whl"
native_sha=23e015303788951042a0a9c325be83618dee9bfd239432147e25b725b83034f0
model="model/whisper-large-v3-turbo-Q4_K_M.gguf"
model_url="https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/18ada752005f5fddef499256f9a458d0b37a203a/whisper-large-v3-turbo-Q4_K_M.gguf"
model_sha=c6e172d0074f0fa9440b88247854b50643cd4bb58b8515c797bbed16d858c7df
vad="model/silero-vad-v6.2-F32.gguf"
vad_url="https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf"
vad_sha=0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6
