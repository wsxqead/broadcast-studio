#pragma once

// A media input whose address carries a secret (SRT passphrase, relay password) is kept in the Windows
// Credential Manager; the scene collection holds only "onframe-secret:<id>". Exports therefore never have it.

#include <obs.hpp>

#include <string>

namespace input_secrets {

bool is_secret_input(const std::string &input);
// Saved "sources" array: replace secret addresses with references. An address that cannot be stored is not written.
void hide(obs_data_array_t *sources, const std::string &collection_id);
// A loaded collection document (a copy): put the addresses back. A missing credential leaves the input empty.
void reveal(obs_data_t *collection);

} // namespace input_secrets
