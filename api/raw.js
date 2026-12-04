  } catch (e) {
    return deny(res, 500, "Server error: " + (e && e.message));
  }
