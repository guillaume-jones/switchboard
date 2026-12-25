// The parts of transcribe.cpp 0.4.2's interface used here, as its package comes without headers.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define TRANSCRIBE_VERSION "0.4.2"

enum { TRANSCRIBE_OK = 0, TRANSCRIBE_ERR_OUTPUT_TRUNCATED = 18, TRANSCRIBE_ERR_OUTPUT_REPETITION = 19 };

typedef struct transcribe_model transcribe_model;
typedef struct transcribe_session transcribe_session;
typedef struct transcribe_vad_session transcribe_vad_session;

typedef struct {
  uint64_t size;
  uint32_t kind;
} transcribe_ext;

typedef struct {
  uint64_t struct_size;
  int task, timestamps, pnc, itn, diarize;
  const char *language, *target_language;
  bool keep_special_tags;
  const transcribe_ext *family;
  int32_t spec_k_drafts;
  const char *const *vocabulary;
  int32_t n_vocabulary;
  const char *prompt, *prefix;
} transcribe_run_params;

typedef struct {
  transcribe_ext ext;
  const char *initial_prompt;
  const int32_t *prompt_tokens;
  size_t n_prompt_tokens;
  int prompt_condition;
  bool condition_on_prev_tokens;
  int32_t max_prev_context_tokens;
  float temperature, temperature_inc, compression_ratio_thold, logprob_thold, no_speech_thold;
  uint32_t seed;
  float max_initial_timestamp;
} transcribe_whisper_run_ext;

typedef struct {
  uint64_t struct_size;
  double threshold, neg_threshold;
  int32_t min_speech_ms, min_silence_ms, speech_pad_ms, max_speech_ms;
} transcribe_vad_params;

typedef struct {
  uint64_t struct_size;
  int32_t n_probs;
  int64_t first_frame;
  int32_t n_segments;
} transcribe_vad_result;

typedef struct {
  uint64_t struct_size;
  int64_t start_sample, end_sample;
} transcribe_vad_segment;

const char *transcribe_version(void);
const char *transcribe_status_string(int status);

// Null parameters mean the defaults.
int transcribe_model_load_file(const char *path, const void *params, transcribe_model **model);
int transcribe_tokenize(const transcribe_model *model, const char *text, int32_t *tokens, size_t capacity);

int transcribe_session_init(transcribe_model *model, const void *params, transcribe_session **session);
void transcribe_run_params_init(transcribe_run_params *params);
void transcribe_whisper_run_ext_init(transcribe_whisper_run_ext *ext);
int transcribe_run(transcribe_session *session, const float *pcm, int count, const transcribe_run_params *params);
const char *transcribe_full_text(const transcribe_session *session);

int transcribe_vad_session_init(transcribe_model *model, const void *params, transcribe_vad_session **session);
void transcribe_vad_params_init(transcribe_vad_params *params);
int transcribe_vad_run(transcribe_vad_session *session, const float *pcm, int count, const transcribe_vad_params *params);
void transcribe_vad_result_init(transcribe_vad_result *result);
int transcribe_vad_get_result(const transcribe_vad_session *session, transcribe_vad_result *result);
void transcribe_vad_segment_init(transcribe_vad_segment *segment);
int transcribe_vad_get_segment(const transcribe_vad_session *session, int index, transcribe_vad_segment *segment);
