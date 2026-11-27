class FishModelerError(Exception):
    """Raised for input we can explain to the user instead of a 500."""

    def __init__(self, message: str, hint: str = ""):
        super().__init__(message)
        self.message = message
        self.hint = hint
